---
name: wibaek-review-deep-scan
description: Wibaek Review explicit entrypoint for deep six-subagent scan. Use only when the user says Wibaek Review deep scan, deep/exhaustive Wibaek Review, or explicitly names wibaek-review-deep-scan.
---

# Review Deep Scan

`wibaek-review-scan`을 기준으로 전체 코드, 시스템 디자인, 아키텍처 디자인을 리뷰한 뒤,
명시적 subagent 6개를 호출해 관점별 누락을 줄이는 deep review에 사용한다.
최종 report format은 `wibaek-review-scan`과 동일하다.

## When To Use

- "깊게 리뷰해줘"
- "여러 관점으로 다시 봐줘"
- "놓친 거 없게 봐줘"
- repository-wide high-confidence review
- false positive를 엄격히 거르고 싶은 scoped module review
- consensus가 confidence를 실질적으로 높이는 design 또는 architecture review

사용자가 depth를 명시적으로 요청하지 않는 빠른 PR feedback에는 사용하지 않는다.

## Setup Workspace Routing

이 workflow가 top-level로 활성화되고 Codex desktop app에서 Wibaek Review MCP setup tool을 사용할 수 있으면,
deep review 실행보다 setup workspace를 먼저 연다.

app setup path:

1. 사용자 요청과 thread context에서 `targetPath`, `mode: "deep"`, target-relative `scope`를 해석한다. deep review는 현재 whole target만 사용하므로 `scope`는 `"."`이다.
2. repository baseline, worklist 작성, subagent dispatch, capability check, goal 생성, discovery 같은 실질 리뷰 작업을 시작하지 않는다.
3. 즉시 `open_wibaek_review_workspace`를 호출한다.
4. 반환된 workspace `sessionId`로 즉시 `await_wibaek_review_start`를 호출하고, 사용자가 Start review를 누를 때까지 기다린다.
5. `await_wibaek_review_start`가 `status: "started"`와 `reviewId`를 반환하면 `get_wibaek_review_context`로 authoritative review context를 로드한다.
6. 그 이후에만 `Goal Setup`, baseline, worklist, subagent lane 실행, validation, impact analysis, final report를 진행한다.
7. wait가 `status: "timed_out"`이면 현재 turn을 종료하고 사용자가 setup을 끝낸 뒤 Continue in Codex를 누르도록 안내한다. 이 경우 terminal/chat fallback으로 전환하거나 goal을 만들지 않는다.

app continuation이 이미 `reviewId`를 포함하면 새 workspace를 열지 않는다. `get_wibaek_review_context`로 context를 로드하고,
validated target, mode, scope, `reviewDir`를 기준으로 이어간다.

Codex CLI, headless run, 또는 app setup tool이 없는 host에서는 기존 terminal/chat workflow를 사용한다. 이 경로에서는
workspace를 열거나 Start review를 기다리지 않는다.

## Goal Setup

실질적인 deep review 작업 전에 `references/goal-setup.md`의 `wibaek-review-deep-scan` objective로 Codex goal을 생성하거나 호환되는 active goal을 이어받는다.

app setup path에서는 사용자가 Start review를 누르고, `reviewId`로 authoritative review context를 로드하기 전에는 goal을 생성하거나 채택하지 않는다.

goal을 완료하려면 6개 subagent lane의 output 또는 capability blocker가 기록되어야 하고,
canonical candidate는 validation 및 impact analysis receipt 또는 rejected/deferred reason을 가져야 하며,
final report가 작성 또는 final response에 포함되어야 한다.

## Workflow

1. `wibaek-review-scan` 규칙으로 target scope, baseline, worklist를 만든다.
2. 같은 baseline과 worklist를 6개 subagent에 명시적으로 전달한다.
3. subagent output은 raw candidate로만 보존하고 즉시 finding으로 승격하지 않는다.
4. `references/semantic-merge.md`로 raw candidate를 canonical candidate set으로 병합한다.
5. canonical candidate set을 `wibaek-review-validation`으로 중앙 검증한다.
6. `wibaek-review-impact-analysis`와 `references/authority-and-priority-policy.md`로 priority를 중앙 보정한다.
7. `wibaek-review-final-report`로 normal final report를 작성한다.

## Required Subagents

가능하면 multi-agent 또는 subagent tool로 정확히 6개 subagent를 명시적으로 호출한다.
각 subagent는 동일한 target, baseline, worklist를 받고 자신에게 배정된 관점의 candidate만 낸다.

1. system architecture, module boundaries, and dependency direction
2. domain model, data ownership, lifecycle invariant, and state consistency
3. integration architecture: API, schema, external contract, event, job, batch, CLI
4. correctness, edge case, and request/data flow
5. performance, reliability, operability, migration, and rollback
6. testing strategy, maintainability, change risk, and abstraction fit

1-3번 lane은 line-local bug보다 architecture/system design 후보를 먼저 찾아야 한다.
4-6번 lane도 code finding만 내지 말고 자신이 본 architecture surface의 outcome을 적는다.

subagent tool을 사용할 수 없으면 deep review라고 주장하지 않는다.
사용자에게 capability 부재를 말하고 ordinary `wibaek-review-scan`으로 fallback할지 확인한다.

## Deep Review Policy

일반 엔지니어링 리뷰는 worker concern을 전부 union하면 노이즈 증폭기가 된다.

- subagent 간 agreement로 confidence를 올린다.
- 약한 one-off concern은 `needs_validation`, `Info`, rejected noise로 처리한다.
- machine-verifiable evidence 또는 explicit authority basis가 강한 one-off finding만 보존한다.
- final report shape는 normal review와 동일하게 유지한다.

## Merge Rules

Subagent output은 discovery input일 뿐이다.
validation과 priority calibration은 중앙에서 수행한다.
같은 root cause는 하나의 canonical candidate로 합치고,
source, control, impact, fix가 다르면 별도 candidate로 유지한다.

## Hard Rules

`references/shared-hard-rules.md`를 읽고 적용한다.
