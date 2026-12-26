import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const MCP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(MCP_DIR, "..");
const SERVER_PATH = path.join(MCP_DIR, "server.mjs");

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

class McpClient {
  static async create(sharedRoot) {
    if (sharedRoot) return new McpClient(sharedRoot, false);
    const root = await mkdtemp(path.join(os.tmpdir(), "wibaek-review-test-"));
    return new McpClient(root, true);
  }

  constructor(root, ownsRoot) {
    this.root = root;
    this.ownsRoot = ownsRoot;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.stdout = "";
    this.child = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        WIBAEK_REVIEW_ROOT: path.join(root, "reviews"),
        WIBAEK_REVIEW_STATE_DIR: path.join(root, "state"),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    this.child.stdout.on("data", (chunk) => this.#handleStdout(chunk));
  }

  #handleStdout(chunk) {
    this.stdout += chunk;
    for (;;) {
      const newline = this.stdout.indexOf("\n");
      if (newline < 0) return;
      const line = this.stdout.slice(0, newline).trim();
      this.stdout = this.stdout.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      clearTimeout(pending.timeout);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    }
  }

  startRequest(method, params = {}, timeoutMs = 1200) {
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} request ${id} timed out. stderr: ${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, { reject, resolve, timeout });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    return { id, promise };
  }

  request(method, params = {}, timeoutMs = 1200) {
    return this.startRequest(method, params, timeoutMs).promise;
  }

  callTool(name, args = {}, timeoutMs = 1200) {
    return this.request("tools/call", { name, arguments: args }, timeoutMs);
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async close() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("MCP test client closed."));
    }
    this.pending.clear();
    this.child.kill();
    if (this.ownsRoot) await rm(this.root, { force: true, recursive: true });
  }
}

async function openWorkspace(client, { mode = "standard", scope = ".", targetPath = PLUGIN_ROOT } = {}) {
  const opened = await client.callTool("open_wibaek_review_workspace", { mode, scope, targetPath });
  return opened.structuredContent.workspace;
}

async function submitWorkspace(client, workspace, { mode = workspace.mode, scope = workspace.scope } = {}) {
  const submitted = await client.callTool("submit_wibaek_review_setup", {
    mode,
    scope,
    sessionId: workspace.id,
    targetPath: workspace.targetPath,
  });
  return submitted.structuredContent.workspace;
}

test("Start reads the latest commit even if HEAD changed after setup", async () => {
  const client = await McpClient.create();
  try {
    const targetPath = path.join(client.root, "repo");
    await mkdir(targetPath);
    const git = (...args) => execFileSync("git", ["-C", targetPath, ...args], { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    const commit = (subject) => git(
      "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "core.hooksPath=/dev/null",
      "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", subject,
    );
    commit("setup subject");
    const workspace = await openWorkspace(client, { targetPath });
    assert.equal(workspace.targetMetadata.revision, git("rev-parse", "HEAD"));
    assert.equal(workspace.targetMetadata.lastCommitSubject, "setup subject");
    assert.equal(workspace.targetMetadata.branch, "main");
    await submitWorkspace(client, workspace);
    commit("new revision");
    const started = await client.callTool("start_wibaek_review", { sessionId: workspace.id });
    const { targetRevision, reviewId } = started.structuredContent.workspace.results;
    assert.equal(targetRevision, git("rev-parse", "HEAD"));
    assert.ok(reviewId.startsWith(targetRevision.slice(0, 6) + "_"));
  } finally {
    await client.close();
  }
});

test("awaited Start does not block app requests", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client);
    await submitWorkspace(client, workspace);
    const awaited = client.callTool("await_wibaek_review_start", { sessionId: workspace.id });
    await delay(30);
    const refreshed = await client.callTool("get_wibaek_review_workspace_state", { sessionId: workspace.id });
    assert.equal(refreshed.structuredContent.workspace.id, workspace.id);
    const [started, startSignal] = await Promise.all([
      client.callTool("start_wibaek_review", { sessionId: workspace.id }),
      awaited,
    ]);
    assert.equal(startSignal.structuredContent.status, "started");
    assert.equal(startSignal.structuredContent.reviewId, started.structuredContent.workspace.results.reviewId);
  } finally {
    await client.close();
  }
});

test("await after Start returns the persisted review immediately", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client);
    await submitWorkspace(client, workspace);
    const started = await client.callTool("start_wibaek_review", { sessionId: workspace.id });
    const startSignal = await client.callTool("await_wibaek_review_start", { sessionId: workspace.id });
    assert.equal(startSignal.structuredContent.status, "started");
    assert.equal(startSignal.structuredContent.reviewId, started.structuredContent.workspace.results.reviewId);
  } finally {
    await client.close();
  }
});

test("a cancelled Start wait can be retried", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client);
    await submitWorkspace(client, workspace);
    const cancelled = client.startRequest("tools/call", {
      name: "await_wibaek_review_start",
      arguments: { sessionId: workspace.id },
    });
    cancelled.promise.catch(() => {});
    await delay(30);
    client.notify("notifications/cancelled", { requestId: cancelled.id, reason: "test cancellation" });
    await delay(30);
    const retried = client.callTool("await_wibaek_review_start", { sessionId: workspace.id });
    await delay(30);
    const [started, startSignal] = await Promise.all([
      client.callTool("start_wibaek_review", { sessionId: workspace.id }),
      retried,
    ]);
    assert.equal(startSignal.structuredContent.reviewId, started.structuredContent.workspace.results.reviewId);
  } finally {
    await client.close();
  }
});

test("review IDs remain unique when reviews start in the same second", async () => {
  const client = await McpClient.create();
  const targetPath = path.join(client.root, "target");
  try {
    await mkdir(targetPath);
    const workspaces = await Promise.all(
      Array.from({ length: 8 }, () => openWorkspace(client, { targetPath })),
    );
    await Promise.all(workspaces.map((workspace) => submitWorkspace(client, workspace)));
    const started = await Promise.all(
      workspaces.map((workspace) =>
        client.callTool("start_wibaek_review", { sessionId: workspace.id }, 10_000),
      ),
    );
    const reviewIds = started.map((result) => result.structuredContent.workspace.results.reviewId);
    assert.equal(new Set(reviewIds).size, reviewIds.length);
    for (const reviewId of reviewIds) {
      assert.match(reviewId, /^local_\d{8}T\d{6}Z_[0-9a-f]{8}$/i);
    }
    const state = JSON.parse(await readFile(path.join(client.root, "state", "workbench.json"), "utf8"));
    assert.equal(Object.keys(state.reviews).length, reviewIds.length);
  } finally {
    await client.close();
  }
});

test("independent MCP processes preserve concurrent state updates", async () => {
  const sharedRoot = await mkdtemp(path.join(os.tmpdir(), "wibaek-review-shared-test-"));
  const clients = await Promise.all(Array.from({ length: 10 }, () => McpClient.create(sharedRoot)));
  try {
    await Promise.all(
      clients.map((client) =>
        client.callTool(
          "open_wibaek_review_workspace",
          { mode: "standard", scope: ".", targetPath: PLUGIN_ROOT },
          10_000,
        ),
      ),
    );
    const state = JSON.parse(await readFile(path.join(sharedRoot, "state", "workbench.json"), "utf8"));
    assert.equal(Object.keys(state.workspaces).length, clients.length);
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
    await rm(sharedRoot, { force: true, recursive: true });
  }
});

test("progress reopens the requested workspace instead of the global latest workspace", async () => {
  const client = await McpClient.create();
  try {
    const firstWorkspace = await openWorkspace(client);
    const secondWorkspace = await openWorkspace(client);
    const reopened = await client.callTool("open_wibaek_review_progress", {
      sessionId: firstWorkspace.id,
    });

    assert.notEqual(firstWorkspace.id, secondWorkspace.id);
    assert.equal(reopened.structuredContent.workspace.id, firstWorkspace.id);

    const workbench = await readFile(path.join(MCP_DIR, "workspace.html"), "utf8");
    assert.doesNotMatch(workbench, /callTool\("open_wibaek_review_progress", \{\}\)/);

    const listed = await client.request("tools/list");
    const progressTool = listed.tools.find((tool) => tool.name === "open_wibaek_review_progress");
    assert.deepEqual(progressTool.inputSchema.required, ["sessionId"]);
  } finally {
    await client.close();
  }
});

test("setup rejects relative scopes outside the target", async () => {
  const client = await McpClient.create();
  try {
    await assert.rejects(
      client.callTool("inspect_wibaek_review_setup", {
        mode: "standard",
        scope: "../outside-target",
        targetPath: PLUGIN_ROOT,
      }),
      /scope must stay inside the target path/i,
    );
  } finally {
    await client.close();
  }
});

test("setup rejects symlink scopes outside the target", async () => {
  const client = await McpClient.create();
  const target = path.join(client.root, "target");
  const outside = path.join(client.root, "outside");
  try {
    await mkdir(target);
    await mkdir(outside);
    await symlink(outside, path.join(target, "escaped"));
    await assert.rejects(
      client.callTool("inspect_wibaek_review_setup", {
        mode: "standard",
        scope: "escaped",
        targetPath: target,
      }),
      /scope must stay inside the target path/i,
    );
  } finally {
    await client.close();
  }
});

test("standard review cannot complete without coverage and a report", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client);
    await submitWorkspace(client, workspace);
    const started = await client.callTool("start_wibaek_review", { sessionId: workspace.id });
    await assert.rejects(
      client.callTool("complete_wibaek_review", {
        reviewId: started.structuredContent.workspace.results.reviewId,
      }),
      /coverage|reporting|report/i,
    );
  } finally {
    await client.close();
  }
});

test("standard review completes after reporting receipts close", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client);
    await submitWorkspace(client, workspace);
    const started = await client.callTool("start_wibaek_review", { sessionId: workspace.id });
    const review = started.structuredContent.workspace.results;
    const reportPath = path.join(review.reviewDir, "report.md");
    await writeFile(reportPath, "# Review\n", "utf8");
    await client.callTool("update_wibaek_review_progress", {
      phase: "reporting",
      reviewId: review.reviewId,
      reviewItemsCompleted: 1,
      reviewItemsTotal: 1,
    });
    const completed = await client.callTool("complete_wibaek_review", {
      markdownReport: reportPath,
      reviewId: review.reviewId,
    });
    assert.equal(completed.structuredContent.review.progress.status, "complete");
    assert.equal(completed.structuredContent.review.reportAvailable, true);
  } finally {
    await client.close();
  }
});

test("standard review rejects report paths outside its review directory", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client);
    await submitWorkspace(client, workspace);
    const started = await client.callTool("start_wibaek_review", { sessionId: workspace.id });
    const review = started.structuredContent.workspace.results;
    const outsideReport = path.join(client.root, "outside-report.md");
    await writeFile(outsideReport, "# Review\n", "utf8");
    await client.callTool("update_wibaek_review_progress", {
      phase: "reporting",
      reviewId: review.reviewId,
      reviewItemsCompleted: 1,
      reviewItemsTotal: 1,
    });
    await assert.rejects(
      client.callTool("complete_wibaek_review", {
        markdownReport: outsideReport,
        reviewId: review.reviewId,
      }),
      /report must stay inside the review directory/i,
    );
  } finally {
    await client.close();
  }
});

test("diff review can complete without repository coverage artifacts", async () => {
  const client = await McpClient.create();
  try {
    const workspace = await openWorkspace(client, { mode: "diff" });
    await submitWorkspace(client, workspace, { mode: "diff" });
    const started = await client.callTool("start_wibaek_review", { sessionId: workspace.id });
    const completed = await client.callTool("complete_wibaek_review", {
      reviewId: started.structuredContent.workspace.results.reviewId,
    });
    assert.equal(completed.structuredContent.review.progress.status, "complete");
  } finally {
    await client.close();
  }
});

test("diff entrypoint routes through the MCP setup workspace", async () => {
  const skill = await readFile(path.join(PLUGIN_ROOT, "skills", "wibaek-review-diff-scan", "SKILL.md"), "utf8");
  assert.match(skill, /^## Setup Workspace Routing$/m);
  assert.match(skill, /mode:\s*"diff"/);
  assert.match(skill, /open_wibaek_review_workspace/);
  assert.match(skill, /await_wibaek_review_start/);
  assert.match(skill, /get_wibaek_review_context/);
});

test("every Wibaek Review skill exposes complete agent interface metadata", async () => {
  const skillNames = [
    "wibaek-review-baseline",
    "wibaek-review-deep-scan",
    "wibaek-review-diff-scan",
    "wibaek-review-discovery",
    "wibaek-review-final-report",
    "wibaek-review-impact-analysis",
    "wibaek-review-scan",
    "wibaek-review-validation",
  ];

  for (const skillName of skillNames) {
    const metadata = await readFile(
      path.join(PLUGIN_ROOT, "skills", skillName, "agents", "openai.yaml"),
      "utf8",
    );
    assert.match(metadata, /^interface:\n/m, `${skillName} is missing interface metadata`);
    assert.match(metadata, /^  display_name: ".+"$/m, `${skillName} is missing display_name`);
    assert.match(metadata, /^  short_description: ".+"$/m, `${skillName} is missing short_description`);
    assert.match(
      metadata,
      new RegExp(`^  default_prompt: ".*\\$${skillName}.*"$`, "m"),
      `${skillName} default_prompt must name the skill`,
    );
    assert.match(metadata, /^policy:\n  allow_implicit_invocation: false$/m);
  }
});

test("MCP server, resource, and workbench use the plugin version", async () => {
  const client = await McpClient.create();
  try {
    const manifest = JSON.parse(await readFile(path.join(PLUGIN_ROOT, ".codex-plugin", "plugin.json"), "utf8"));
    const workbench = await readFile(path.join(MCP_DIR, "workspace.html"), "utf8");
    const initialized = await client.request("initialize", { protocolVersion: "2025-11-21" });
    const resources = await client.request("resources/list");
    assert.equal(initialized.serverInfo.version, manifest.version);
    assert.equal(resources.resources[0].uri, `ui://wibaek-review/${manifest.version}/workspace.html`);
    assert.match(workbench, new RegExp(`appInfo: \\{ name: "Wibaek Review", version: "${manifest.version}" \\}`));
  } finally {
    await client.close();
  }
});
