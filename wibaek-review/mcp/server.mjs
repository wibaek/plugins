import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_MANIFEST = JSON.parse(await readFile(path.join(PLUGIN_ROOT, ".codex-plugin", "plugin.json"), "utf8"));
const SERVER_VERSION = PLUGIN_MANIFEST.version;
const RESOURCE_URI = `ui://wibaek-review/${SERVER_VERSION}/workspace.html`;
const LEGACY_RESOURCE_URI = "ui://wibaek-review/workspace.html";
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
const RESOURCE_UI_META = {
  csp: { connectDomains: [], resourceDomains: [] },
  permissions: { clipboardWrite: {} },
};
const REVIEW_PHASES = ["setup", "baseline", "discovery", "validation", "impact", "reporting"];
const REVIEW_MODES = ["standard", "diff", "deep"];
const DIFF_TARGET_TYPES = ["working-tree", "staged", "branch", "commit-range", "patch-file"];
const WAIT_TIMEOUT_MS = 14 * 60 * 1000;
const STATE_LOCK_RETRY_MS = 10;
const STATE_LOCK_TIMEOUT_MS = 15_000;
const STATE_LOCK_STALE_MS = 60_000;

const waitersBySessionId = new Map();
let stateMutationQueue = Promise.resolve();

class CancelledRequestError extends Error {}

function homePath(...segments) {
  return path.join(os.homedir(), ...segments);
}

function stateDir() {
  if (process.env.WIBAEK_REVIEW_STATE_DIR?.trim()) {
    return path.resolve(process.env.WIBAEK_REVIEW_STATE_DIR.trim());
  }
  const codexHome = process.env.CODEX_HOME?.trim()
    ? path.resolve(process.env.CODEX_HOME.trim())
    : homePath(".codex");
  return path.join(codexHome, "state", "plugins", "wibaek-review");
}

function statePath() {
  return path.join(stateDir(), "workbench.json");
}

function stateLockPath() {
  return path.join(stateDir(), ".workbench.lock");
}

function reviewRoot() {
  if (process.env.WIBAEK_REVIEW_ROOT?.trim()) {
    return path.resolve(process.env.WIBAEK_REVIEW_ROOT.trim());
  }
  return path.join(os.tmpdir(), "wibaek-review");
}

function now() {
  return new Date().toISOString();
}

function safeSegment(value) {
  return String(value || "target")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "target";
}

function defaultState() {
  return {
    version: 1,
    latestWorkspaceId: null,
    workspaces: {},
    reviews: {},
  };
}

async function loadState() {
  try {
    const raw = await readFile(statePath(), "utf8");
    const parsed = JSON.parse(raw);
    return {
      ...defaultState(),
      ...parsed,
      workspaces: parsed.workspaces && typeof parsed.workspaces === "object" ? parsed.workspaces : {},
      reviews: parsed.reviews && typeof parsed.reviews === "object" ? parsed.reviews : {},
    };
  } catch (error) {
    if (error?.code === "ENOENT") return defaultState();
    throw error;
  }
}

async function saveState(state) {
  await mkdir(stateDir(), { recursive: true });
  const target = statePath();
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, target);
}

async function acquireStateLock() {
  await mkdir(stateDir(), { recursive: true });
  const lockPath = stateLockPath();
  const ownerPath = path.join(lockPath, "owner");
  const ownerToken = `${process.pid}:${randomUUID()}`;
  const startedAt = Date.now();

  for (;;) {
    try {
      await mkdir(lockPath);
      try {
        await writeFile(ownerPath, ownerToken, { mode: 0o600 });
      } catch (error) {
        await rm(lockPath, { force: true, recursive: true });
        throw error;
      }
      return async () => {
        let currentOwner;
        try {
          currentOwner = await readFile(ownerPath, "utf8");
        } catch (error) {
          if (error?.code === "ENOENT") return;
          throw error;
        }
        if (currentOwner === ownerToken) {
          await rm(lockPath, { force: true, recursive: true });
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;

      let lockStat;
      try {
        lockStat = await stat(lockPath);
      } catch (statError) {
        if (statError?.code === "ENOENT") continue;
        throw statError;
      }
      if (Date.now() - lockStat.mtimeMs > STATE_LOCK_STALE_MS) {
        await rm(lockPath, { force: true, recursive: true });
        continue;
      }
      if (Date.now() - startedAt >= STATE_LOCK_TIMEOUT_MS) {
        throw new Error("Timed out waiting for the Wibaek Review state lock.");
      }
      await delay(STATE_LOCK_RETRY_MS);
    }
  }
}

function withState(mutator) {
  const operation = stateMutationQueue.then(async () => {
    const releaseStateLock = await acquireStateLock();
    try {
      const state = await loadState();
      const result = await mutator(state);
      await saveState(state);
      return result;
    } finally {
      await releaseStateLock();
    }
  });
  stateMutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

function text(value, maximum = 4096) {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maximum);
}

function requireUuid(value, label) {
  const current = text(value, 128);
  if (!current || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(current)) {
    throw new Error(`${label} must be a UUID.`);
  }
  return current;
}

function normalizeMode(value) {
  const mode = text(value, 32) || "standard";
  if (!REVIEW_MODES.includes(mode)) throw new Error(`Unsupported review mode: ${mode}`);
  return mode;
}

const pendingGitMetadata = new Map();

function gitMetadata(targetPath) {
  const pending = pendingGitMetadata.get(targetPath);
  if (pending) return pending;
  const read = readGitMetadata(targetPath).finally(() => pendingGitMetadata.delete(targetPath));
  pendingGitMetadata.set(targetPath, read);
  return read;
}

async function readGitMetadata(targetPath) {
  try {
    const [rootResult, branchResult, commitResult] = await Promise.all([
      execFileAsync("git", ["-C", targetPath, "rev-parse", "--show-toplevel"], { timeout: 5000 }),
      execFileAsync("git", ["-C", targetPath, "branch", "--show-current"], { timeout: 5000 }),
      execFileAsync("git", ["-C", targetPath, "log", "-1", "--no-show-signature", "--pretty=%H%n%s"], { timeout: 5000 }),
    ]);
    const root = rootResult.stdout.trim();
    const [revision, ...subject] = commitResult.stdout.split("\n");
    const branch = branchResult.stdout.trim() || "detached";
    const lastCommitSubject = subject.join("\n").trim();
    return {
      isGit: true,
      gitRoot: root,
      branch,
      revision,
      shortRevision: revision.slice(0, 6),
      lastCommitSubject,
    };
  } catch {
    return { isGit: false };
  }
}

async function currentRevision(targetPath) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", targetPath, "rev-parse", "--verify", "HEAD^{commit}"], { timeout: 5000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function inspectTargetPath(targetPath) {
  const resolved = path.resolve(text(targetPath) || process.cwd());
  const info = await stat(resolved).catch(() => {
    throw new Error(`Target path does not exist: ${resolved}`);
  });
  if (!info.isDirectory()) {
    throw new Error(`Target path must be a directory: ${resolved}`);
  }
  const metadata = await gitMetadata(resolved);
  return {
    displayName: path.basename(resolved),
    targetPath: resolved,
    targetMetadata: {
      ...metadata,
      scannable: true,
    },
  };
}

function normalizeScope(scope) {
  return text(scope, 4096) || ".";
}

function assertPathInside(rootPath, candidatePath, message = "Review scope must stay inside the target path.") {
  const relative = path.relative(rootPath, candidatePath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(message);
  }
}

function normalizeDiffTarget(diffTarget, mode) {
  if (mode !== "diff") return null;
  const source = text(diffTarget?.source, 32) || "working-tree";
  if (!DIFF_TARGET_TYPES.includes(source)) throw new Error(`Unsupported diff target: ${source}`);
  const normalized = {
    source,
    base: text(diffTarget?.base, 200) || "",
    compare: text(diffTarget?.compare, 200) || "",
    pathspec: text(diffTarget?.pathspec, 4096) || "",
    patchFile: text(diffTarget?.patchFile, 4096) || "",
  };
  if (source === "branch" && (!normalized.base || !normalized.compare)) {
    throw new Error("Branch diff requires both base branch and compare ref.");
  }
  if (source === "commit-range" && (!normalized.base || !normalized.compare)) {
    throw new Error("Commit range diff requires both base and head commits.");
  }
  if (source === "patch-file" && !normalized.patchFile) {
    throw new Error("Patch file diff requires a patch file path.");
  }
  return normalized;
}

function diffTargetLabel(diffTarget) {
  if (!diffTarget) return null;
  if (diffTarget.source === "commit-range" && diffTarget.base === "HEAD~1" && diffTarget.compare === "HEAD") return "Latest commit";
  if (diffTarget.source === "branch") return `${diffTarget.base || "main"}...${diffTarget.compare || "HEAD"}`;
  if (diffTarget.source === "commit-range") return `${diffTarget.base || "base"}..${diffTarget.compare || "head"}`;
  if (diffTarget.source === "patch-file") return diffTarget.patchFile || "Patch file";
  if (diffTarget.source === "staged") return "Staged changes";
  return "Uncommitted changes";
}

async function inspectSetupValues({ targetPath, scope, mode, diffTarget }) {
  const target = await inspectTargetPath(targetPath);
  const normalizedMode = normalizeMode(mode);
  const normalizedScope = normalizeScope(scope);
  if (normalizedMode === "deep" && normalizedScope !== ".") {
    throw new Error("Deep Wibaek Review currently uses the whole target. Use scope '.'.");
  }
  const resolvedScope = path.resolve(target.targetPath, normalizedScope);
  assertPathInside(target.targetPath, resolvedScope);
  const [realTargetPath, realScopePath] = await Promise.all([
    realpath(target.targetPath),
    realpath(resolvedScope).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    }),
  ]);
  if (realScopePath) {
    assertPathInside(realTargetPath, realScopePath);
  }
  return {
    diffTarget: normalizeDiffTarget(diffTarget, normalizedMode),
    mode: normalizedMode,
    scope: normalizedScope,
    target,
  };
}

function reviewLabel(mode) {
  if (mode === "diff") return "Diff review";
  if (mode === "deep") return "Deep review";
  return "Codebase review";
}

function phaseLabel(phase) {
  return {
    setup: "Preparing review",
    baseline: "Mapping architecture",
    discovery: "Reviewing code",
    validation: "Validating findings",
    impact: "Calibrating impact",
    reporting: "Building report",
  }[phase] || phase;
}

function recentWorkspaceTargets(state) {
  const seen = new Set();
  return Object.values(state.workspaces || {})
    .filter((workspace) => workspace?.targetPath)
    .sort((left, right) => String(right.updatedAt || right.createdAt || "").localeCompare(String(left.updatedAt || left.createdAt || "")))
    .filter((workspace) => {
      if (seen.has(workspace.targetPath)) return false;
      seen.add(workspace.targetPath);
      return true;
    })
    .slice(0, 5)
    .map((workspace) => ({
      targetPath: workspace.targetPath,
      targetTitle: workspace.targetTitle || path.basename(workspace.targetPath),
    }));
}

function workspaceState(state, workspaceId) {
  const workspace = state.workspaces[workspaceId];
  if (!workspace) throw new Error("Wibaek Review workspace not found.");
  const result = {
    diffTarget: workspace.diffTarget || null,
    id: workspace.id,
    mode: workspace.mode,
    scope: workspace.scope,
    setup: { submitted: Boolean(workspace.submitted) },
    setupValidation: { valid: Boolean(workspace.submitted), error: null },
    targetPath: workspace.targetPath,
    targetTitle: workspace.targetTitle,
    targetSummary: workspace.targetSummary,
    targetMetadata: workspace.targetMetadata,
    recentTargets: recentWorkspaceTargets(state),
    updatedAt: workspace.updatedAt,
    userContext: workspace.userContext,
  };
  if (workspace.activeReviewId) {
    result.results = reviewState(state, workspace.activeReviewId);
  }
  return result;
}

function reviewState(state, reviewId) {
  const review = state.reviews[reviewId];
  if (!review) throw new Error("Wibaek Review run not found.");
  return {
    artifacts: review.artifacts || {},
    failureMessage: review.failureMessage || null,
    findings: review.findings || [],
    findingCount: review.findingCount || 0,
    diffTarget: review.diffTarget || null,
    mode: review.mode,
    progress: {
      coverage: {
        closedRows: review.reviewItemsCompleted || 0,
        worklistRows: review.reviewItemsTotal || 0,
      },
      phase: review.phase,
      status: review.status,
      updatedAt: review.updatedAt,
    },
    reportAvailable: Boolean(review.artifacts?.markdownReport),
    reviewDir: review.reviewDir,
    reviewId: review.id,
    scope: review.scope,
    targetPath: review.targetPath,
    targetRevision: review.targetRevision,
    updatedAt: review.updatedAt,
    userContext: review.userContext,
  };
}

function toolResult(summary, structuredContent, meta) {
  return {
    content: [{ type: "text", text: summary }],
    structuredContent,
    ...(meta ? { _meta: meta } : {}),
  };
}

function workspaceResult(workspace, renderApp = false) {
  return toolResult(
    workspace.results
      ? `Wibaek Review state is attached at ${workspace.results.reviewDir}.`
      : "Wibaek Review workspace is ready.",
    { workspace },
    renderApp ? { "openai/outputTemplate": RESOURCE_URI } : undefined,
  );
}

function handoffPrompt(review) {
  const skill = review.mode === "diff"
    ? "wibaek-review:wibaek-review-diff-scan"
    : review.mode === "deep"
      ? "wibaek-review:wibaek-review-deep-scan"
      : "wibaek-review:wibaek-review-scan";
  const diffTarget = review.mode === "diff" && review.diffTarget
    ? ` Diff target: ${diffTargetLabel(review.diffTarget)}.`
    : "";
  return `Continue Wibaek Review ${review.id}. First load the authoritative review context with get_wibaek_review_context using reviewId ${review.id}.${diffTarget} Use the ${skill} workflow for this validated target before substantive review work. Call update_wibaek_review_progress whenever the workflow enters a new phase: baseline, discovery, validation, impact, and reporting. If you know the review worklist size, set reviewItemsTotal and update reviewItemsCompleted as receipts close. Write any durable report artifacts under ${review.reviewDir}. When the review is complete, call complete_wibaek_review with reviewId ${review.id} and the markdown report path if one exists. If the review cannot continue because of an unrecoverable blocker or explicit cancellation, call fail_wibaek_review with the exact reason.`;
}

function resolveStartWaiter(sessionId, payload) {
  const waiter = waitersBySessionId.get(sessionId);
  if (!waiter) return false;
  clearTimeout(waiter.timeout);
  waitersBySessionId.delete(sessionId);
  waiter.resolve(payload);
  return true;
}

function cancelStartWaiter(requestId) {
  for (const [sessionId, waiter] of waitersBySessionId) {
    if (waiter.requestId !== requestId) continue;
    clearTimeout(waiter.timeout);
    waitersBySessionId.delete(sessionId);
    waiter.reject(new CancelledRequestError("Wibaek Review start wait was cancelled."));
    return true;
  }
  return false;
}

async function waitForStart(sessionId, requestId) {
  if (waitersBySessionId.has(sessionId)) {
    throw new Error(`A Wibaek Review start waiter already exists for session ${sessionId}.`);
  }
  const pending = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      waitersBySessionId.delete(sessionId);
      resolve({
        content: [{ type: "text", text: "No Wibaek Review was started before the setup wait expired. End this turn without starting review work." }],
        structuredContent: { status: "timed_out" },
      });
    }, WAIT_TIMEOUT_MS);
    waitersBySessionId.set(sessionId, { reject, requestId, resolve, timeout });
  });
  try {
    const state = await loadState();
    const workspace = state.workspaces[sessionId];
    if (!workspace) throw new Error("Wibaek Review workspace not found.");
    const review = workspace.activeReviewId ? state.reviews[workspace.activeReviewId] : null;
    if (review) {
      resolveStartWaiter(sessionId, {
        content: [{ type: "text", text: handoffPrompt(review) }],
        structuredContent: { status: "started", reviewId: review.id },
      });
    }
  } catch (error) {
    const waiter = waitersBySessionId.get(sessionId);
    if (waiter) {
      clearTimeout(waiter.timeout);
      waitersBySessionId.delete(sessionId);
      waiter.reject(error);
    }
  }
  return pending;
}

async function createReviewDir(targetPath, reviewId) {
  const targetName = safeSegment(path.basename(targetPath));
  const reviewDir = path.join(reviewRoot(), targetName, reviewId);
  await mkdir(path.join(reviewDir, "artifacts"), { recursive: true });
  return reviewDir;
}

async function handleToolCall(name, args = {}, context = {}) {
  if (name === "open_wibaek_review_workspace") {
    const inspected = args.targetPath
      ? await inspectSetupValues({ targetPath: args.targetPath, scope: args.scope, mode: args.mode, diffTarget: args.diffTarget }).catch(() => null)
      : null;
    return withState(async (state) => {
      const workspaceId = randomUUID();
      const timestamp = now();
      const targetPath = inspected?.target.targetPath || text(args.targetPath);
      const mode = inspected?.mode || normalizeMode(args.mode);
      state.workspaces[workspaceId] = {
        id: workspaceId,
        activeReviewId: null,
        createdAt: timestamp,
        diffTarget: inspected?.diffTarget || normalizeDiffTarget(args.diffTarget, mode),
        mode,
        scope: inspected?.scope || normalizeScope(args.scope),
        submitted: false,
        targetPath,
        targetTitle: text(args.targetTitle, 200) || (targetPath ? path.basename(targetPath) : null),
        targetSummary: text(args.targetSummary, 2400),
        targetMetadata: inspected?.target.targetMetadata || null,
        updatedAt: timestamp,
        userContext: text(args.userContext, 2400),
      };
      state.latestWorkspaceId = workspaceId;
      const workspace = workspaceState(state, workspaceId);
      const result = workspaceResult(workspace, true);
      result.content[0].text += ` Workspace session ID: ${workspaceId}. Call await_wibaek_review_start with this sessionId now and wait for the user to press Start review.`;
      return result;
    });
  }

  if (name === "await_wibaek_review_start") {
    const sessionId = requireUuid(args.sessionId, "sessionId");
    return waitForStart(sessionId, context.requestId);
  }

  if (name === "open_wibaek_review_progress") {
    const sessionId = requireUuid(args.sessionId, "sessionId");
    const state = await loadState();
    return workspaceResult(workspaceState(state, sessionId), true);
  }

  if (name === "inspect_wibaek_review_setup") {
    const setup = await inspectSetupValues(args);
    return toolResult("Validated Wibaek Review setup.", { setup });
  }

  if (name === "submit_wibaek_review_setup") {
    const sessionId = requireUuid(args.sessionId, "sessionId");
    const setup = await inspectSetupValues(args);
    return withState(async (state) => {
      const workspace = state.workspaces[sessionId];
      if (!workspace) throw new Error("Wibaek Review workspace not found.");
      if (workspace.activeReviewId) throw new Error("This workspace already has a review.");
      Object.assign(workspace, {
        diffTarget: setup.diffTarget,
        mode: setup.mode,
        scope: setup.scope,
        submitted: true,
        targetPath: setup.target.targetPath,
        targetTitle: setup.target.displayName,
        targetSummary: text(args.targetSummary, 2400) || reviewLabel(setup.mode),
        targetMetadata: setup.target.targetMetadata,
        updatedAt: now(),
        userContext: text(args.userContext, 2400),
      });
      state.latestWorkspaceId = sessionId;
      return workspaceResult(workspaceState(state, sessionId));
    });
  }

  if (name === "start_wibaek_review") {
    const sessionId = requireUuid(args.sessionId, "sessionId");
    let startedReview;
    const result = await withState(async (state) => {
      const workspace = state.workspaces[sessionId];
      if (!workspace) throw new Error("Wibaek Review workspace not found.");
      if (!workspace.submitted || !workspace.targetPath) {
        throw new Error("Save Wibaek Review setup before starting the review.");
      }
      if (workspace.activeReviewId && state.reviews[workspace.activeReviewId]?.status === "running") {
        startedReview = state.reviews[workspace.activeReviewId];
        return workspaceResult(workspaceState(state, sessionId));
      }
      const timestamp = now();
      const revision = await currentRevision(workspace.targetPath);
      const shortRevision = revision?.slice(0, 6) || "local";
      const reviewId = `${safeSegment(shortRevision)}_${timestamp.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}_${randomUUID().slice(0, 8)}`;
      const reviewDir = await createReviewDir(workspace.targetPath, reviewId);
      state.reviews[reviewId] = {
        id: reviewId,
        artifacts: {},
        createdAt: timestamp,
        diffTarget: workspace.diffTarget || null,
        failureMessage: null,
        findingCount: 0,
        findings: [],
        mode: workspace.mode,
        phase: "baseline",
        reviewDir,
        reviewItemsCompleted: 0,
        reviewItemsTotal: 0,
        scope: workspace.scope,
        startedAt: timestamp,
        status: "running",
        targetPath: workspace.targetPath,
        targetRevision: revision || "unversioned",
        updatedAt: timestamp,
        userContext: workspace.userContext,
        workspaceId: sessionId,
      };
      workspace.activeReviewId = reviewId;
      workspace.updatedAt = timestamp;
      state.latestWorkspaceId = sessionId;
      startedReview = state.reviews[reviewId];
      return workspaceResult(workspaceState(state, sessionId));
    });
    const waitingTurnNotified = resolveStartWaiter(sessionId, {
      content: [{ type: "text", text: handoffPrompt(startedReview) }],
      structuredContent: { status: "started", reviewId: startedReview.id },
    });
    result.structuredContent.waitingTurnNotified = waitingTurnNotified;
    return result;
  }

  if (name === "get_wibaek_review_workspace_state") {
    const sessionId = requireUuid(args.sessionId, "sessionId");
    const state = await loadState();
    return workspaceResult(workspaceState(state, sessionId));
  }

  if (name === "get_wibaek_review_context") {
    const reviewId = text(args.reviewId, 128);
    const state = await loadState();
    const review = state.reviews[reviewId];
    if (!review) throw new Error("Wibaek Review run not found.");
    const workspaceId = review.workspaceId || Object.values(state.workspaces).find((workspace) => workspace.activeReviewId === reviewId)?.id;
    if (!workspaceId) throw new Error("Wibaek Review workspace not found for this review.");
    return toolResult("Loaded Wibaek Review context.", {
      review: reviewState(state, reviewId),
      workspace: workspaceState(state, workspaceId),
    });
  }

  if (name === "update_wibaek_review_progress") {
    const reviewId = text(args.reviewId, 128);
    return withState(async (state) => {
      const review = state.reviews[reviewId];
      if (!review) throw new Error("Wibaek Review run not found.");
      if (review.status !== "running") throw new Error("Only a running review can update progress.");
      const nextPhase = text(args.phase, 32);
      if (nextPhase && !REVIEW_PHASES.includes(nextPhase)) {
        throw new Error(`Unsupported review phase: ${nextPhase}`);
      }
      if (nextPhase) review.phase = nextPhase;
      for (const [field, arg] of [
        ["reviewItemsTotal", args.reviewItemsTotal],
        ["reviewItemsCompleted", args.reviewItemsCompleted],
        ["findingCount", args.findingCount],
      ]) {
        if (arg !== undefined) {
          const value = Number(arg);
          if (!Number.isInteger(value) || value < 0) throw new Error(`${field} must be a non-negative integer.`);
          review[field] = value;
        }
      }
      if (review.reviewItemsCompleted > review.reviewItemsTotal && review.reviewItemsTotal > 0) {
        throw new Error("reviewItemsCompleted cannot exceed reviewItemsTotal.");
      }
      review.updatedAt = now();
      return toolResult("Updated Wibaek Review progress.", { review: reviewState(state, reviewId) });
    });
  }

  if (name === "complete_wibaek_review") {
    const reviewId = text(args.reviewId, 128);
    return withState(async (state) => {
      const review = state.reviews[reviewId];
      if (!review) throw new Error("Wibaek Review run not found.");
      if (review.status !== "running") throw new Error("Only a running review can be completed.");
      const markdownReport = text(args.markdownReport, 4096);
      const requiresReceipts = review.mode === "standard" || review.mode === "deep";
      if (requiresReceipts) {
        if (review.phase !== "reporting") {
          throw new Error("Standard and deep reviews must enter the reporting phase before completion.");
        }
        if (review.reviewItemsTotal < 1 || review.reviewItemsCompleted !== review.reviewItemsTotal) {
          throw new Error("Standard and deep reviews require closed coverage before completion.");
        }
        if (!markdownReport) {
          throw new Error("Standard and deep reviews require a Markdown report before completion.");
        }
      }
      if (markdownReport) {
        const resolvedReport = path.resolve(markdownReport);
        assertPathInside(review.reviewDir, resolvedReport, "Markdown report must stay inside the review directory.");
        const reportInfo = await stat(resolvedReport).catch(() => null);
        if (!reportInfo?.isFile()) throw new Error("Markdown report must be an existing file inside the review directory.");
        review.artifacts.markdownReport = resolvedReport;
      }
      if (Array.isArray(args.findings)) {
        review.findings = args.findings.slice(0, 100);
        review.findingCount = review.findings.length;
      }
      review.phase = "reporting";
      review.status = "complete";
      review.completedAt = now();
      review.updatedAt = review.completedAt;
      return toolResult("Completed Wibaek Review.", { review: reviewState(state, reviewId) });
    });
  }

  if (name === "fail_wibaek_review") {
    const reviewId = text(args.reviewId, 128);
    return withState(async (state) => {
      const review = state.reviews[reviewId];
      if (!review) throw new Error("Wibaek Review run not found.");
      review.status = "failed";
      review.failureMessage = text(args.message, 2400) || "Review failed.";
      review.updatedAt = now();
      return toolResult("Recorded Wibaek Review failure.", { review: reviewState(state, reviewId) });
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

function objectSchema(properties, required = []) {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
}

const reviewModeSchema = { type: "string", enum: REVIEW_MODES };
const phaseSchema = { type: "string", enum: REVIEW_PHASES };
const diffTargetSchema = {
  type: "object",
  properties: {
    source: { type: "string", enum: DIFF_TARGET_TYPES },
    base: { type: "string", maxLength: 200 },
    compare: { type: "string", maxLength: 200 },
    pathspec: { type: "string", maxLength: 4096 },
    patchFile: { type: "string", maxLength: 4096 },
  },
  additionalProperties: false,
};

function tool(name, title, description, inputSchema, meta, annotations = {}) {
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      ...annotations,
    },
    _meta: meta,
  };
}

const modelMeta = {
  ui: { resourceUri: RESOURCE_URI, visibility: ["model"] },
  "ui/resourceUri": RESOURCE_URI,
  "openai/outputTemplate": RESOURCE_URI,
  "openai/widgetAccessible": true,
};
const appMeta = {
  ui: { resourceUri: RESOURCE_URI, visibility: ["app"] },
  "openai/widgetAccessible": true,
};
const modelActionMeta = { ui: { visibility: ["model"] } };

const tools = [
  tool(
    "open_wibaek_review_workspace",
    "Open Wibaek Review",
    "Create a Wibaek Review workspace with an optional target and mode, then render the local review workbench.",
    objectSchema({
      diffTarget: diffTargetSchema,
      mode: reviewModeSchema,
      scope: { type: "string", minLength: 1, maxLength: 4096 },
      targetPath: { type: "string", minLength: 1, maxLength: 4096 },
      targetSummary: { type: "string", maxLength: 2400 },
      targetTitle: { type: "string", maxLength: 200 },
      userContext: { type: "string", maxLength: 2400 },
    }),
    modelMeta,
  ),
  tool("await_wibaek_review_start", "Wait for Wibaek Review Start", "Wait for the user to press Start review in the workbench.", objectSchema({ sessionId: { type: "string", format: "uuid" } }, ["sessionId"]), modelActionMeta),
  tool("open_wibaek_review_progress", "Open Wibaek Review Progress", "App-only. Reopen a specific Wibaek Review workspace.", objectSchema({ sessionId: { type: "string", format: "uuid" } }, ["sessionId"]), appMeta, { idempotentHint: true }),
  tool("inspect_wibaek_review_setup", "Validate Wibaek Review Setup", "App-only. Validate target, scope, and mode without saving setup.", objectSchema({
    diffTarget: diffTargetSchema,
    mode: reviewModeSchema,
    scope: { type: "string", minLength: 1, maxLength: 4096 },
    targetPath: { type: "string", minLength: 1, maxLength: 4096 },
  }, ["mode", "scope", "targetPath"]), appMeta, { readOnlyHint: true, idempotentHint: true }),
  tool("submit_wibaek_review_setup", "Save Wibaek Review Setup", "App-only. Save validated local review setup.", objectSchema({
    diffTarget: diffTargetSchema,
    mode: reviewModeSchema,
    scope: { type: "string", minLength: 1, maxLength: 4096 },
    sessionId: { type: "string", format: "uuid" },
    targetPath: { type: "string", minLength: 1, maxLength: 4096 },
    targetSummary: { type: "string", maxLength: 2400 },
    userContext: { type: "string", maxLength: 2400 },
  }, ["mode", "scope", "sessionId", "targetPath"]), appMeta, { idempotentHint: true }),
  tool("start_wibaek_review", "Start Wibaek Review", "App-only. Create a durable local review run and artifact directory.", objectSchema({ sessionId: { type: "string", format: "uuid" } }, ["sessionId"]), appMeta),
  tool("get_wibaek_review_workspace_state", "Refresh Wibaek Review Workspace", "App-only. Refresh saved review state.", objectSchema({ sessionId: { type: "string", format: "uuid" } }, ["sessionId"]), appMeta, { idempotentHint: true }),
  tool("get_wibaek_review_context", "Get Wibaek Review Context", "Load authoritative target, mode, scope, artifact directory, and progress for a launched review.", objectSchema({ reviewId: { type: "string", minLength: 1, maxLength: 128 } }, ["reviewId"]), modelActionMeta, { idempotentHint: true }),
  tool("update_wibaek_review_progress", "Update Wibaek Review Progress", "Record a meaningful live review phase or coverage milestone in the workbench.", objectSchema({
    findingCount: { type: "integer", minimum: 0 },
    phase: phaseSchema,
    reviewId: { type: "string", minLength: 1, maxLength: 128 },
    reviewItemsCompleted: { type: "integer", minimum: 0 },
    reviewItemsTotal: { type: "integer", minimum: 0 },
  }, ["reviewId"]), modelActionMeta, { idempotentHint: true }),
  tool("complete_wibaek_review", "Complete Wibaek Review", "Mark a review complete and attach final artifacts.", objectSchema({
    findings: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: true } },
    markdownReport: { type: "string", maxLength: 4096 },
    reviewId: { type: "string", minLength: 1, maxLength: 128 },
  }, ["reviewId"]), modelActionMeta, { idempotentHint: true }),
  tool("fail_wibaek_review", "Fail Wibaek Review", "Mark a review failed after an unrecoverable blocker or explicit cancellation.", objectSchema({
    message: { type: "string", minLength: 1, maxLength: 2400 },
    reviewId: { type: "string", minLength: 1, maxLength: 128 },
  }, ["message", "reviewId"]), modelActionMeta, { destructiveHint: true, idempotentHint: true }),
];

async function readResource(uri) {
  if (uri !== RESOURCE_URI && uri !== LEGACY_RESOURCE_URI) {
    throw new Error(`Unknown resource: ${uri}`);
  }
  const html = await readFile(path.join(PLUGIN_ROOT, "mcp", "workspace.html"), "utf8");
  return {
    contents: [{
      uri,
      mimeType: RESOURCE_MIME_TYPE,
      text: html,
      _meta: { ui: RESOURCE_UI_META },
    }],
  };
}

async function handleRequest(message) {
  const { method, params = {} } = message;
  if (method === "initialize") {
    return {
      protocolVersion: params.protocolVersion || "2025-11-21",
      capabilities: {
        extensions: { "com.openai": {} },
        resources: {},
        tools: { listChanged: false },
      },
      serverInfo: { name: "wibaek-review", version: SERVER_VERSION },
      instructions: "Use Wibaek Review tools to open a review workbench, wait for Start review, update progress, and complete the review.",
    };
  }
  if (method === "ping") return {};
  if (method === "tools/list") return { tools };
  if (method === "tools/call") {
    const result = await handleToolCall(params.name, params.arguments || {}, { requestId: message.id });
    return result;
  }
  if (method === "prompts/list") return { prompts: [] };
  if (method === "resources/templates/list") return { resourceTemplates: [] };
  if (method === "resources/list") {
    return {
      resources: [{
        uri: RESOURCE_URI,
        name: "Wibaek Review Workspace",
        description: "Local Wibaek Review setup and progress workbench.",
        mimeType: RESOURCE_MIME_TYPE,
        _meta: { ui: RESOURCE_UI_META },
      }],
    };
  }
  if (method === "resources/read") return readResource(params.uri);
  throw new Error(`Unsupported MCP method: ${method}`);
}

function send(payload) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
}

async function dispatch(message) {
  if (!message || typeof message !== "object") return;
  if (message.method === "notifications/cancelled") {
    cancelStartWaiter(message.params?.requestId);
    return;
  }
  if (!("id" in message)) return;
  try {
    const result = await handleRequest(message);
    send({ id: message.id, result });
  } catch (error) {
    if (error instanceof CancelledRequestError) return;
    send({
      id: message.id,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : String(error),
      },
    });
  }
}

let buffer = "";

function enqueueDispatch(message) {
  void dispatch(message).catch((error) => {
    send({
      id: message?.id ?? null,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : String(error),
      },
    });
  });
}

createReadStream(null, { fd: 0, encoding: "utf8" })
  .on("data", (chunk) => {
    buffer += chunk;
    for (;;) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex < 0) break;
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line) continue;
      try {
        enqueueDispatch(JSON.parse(line));
      } catch (error) {
        send({
          id: null,
          error: {
            code: -32700,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    }
  })
  .on("error", (error) => {
    console.error(error);
    process.exitCode = 1;
  });
