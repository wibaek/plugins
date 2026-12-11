---
name: github-pr-writer
description: branch의 commit과 diff를 근거로 GitHub PR 제목·본문을 쓰고, 요청하면 PR을 만들거나 고친다. PR 올리기, PR 설명 작성, stacked PR에 사용한다.
---

# GitHub PR Writer

branch를 review 가능한 PR로 요약한다. 추측이 아니라 git 근거로 쓴다.

## 워크플로우

1. 근거를 모은다.
   - `git fetch origin`, `git status --short`로 원격 상태와 uncommitted work를 확인한다. 중요한 작업이 uncommitted면 PR 설명이 불완전할 수 있다고 말한다.
   - base는 사용자 지시, stacked PR이면 부모 branch, 그 외에는 `gh repo view --json defaultBranchRef`의 기본 branch 순으로 정한다. 현재 branch의 tracking branch는 base가 아니다.
   - `git log --oneline origin/<base>..HEAD`, `git diff --stat origin/<base>...HEAD`와 필요한 diff로 delta를 본다.
   - `gh pr view`로 이 branch에 열린 PR이 있는지 확인한다.
   - 관련 없는 작업이 섞여 있으면 지적하고 분리를 권한다.

2. 제목을 쓴다. repository convention을 따르고, 없으면 reviewer에게 중요한 결과를 짧고 구체적으로 쓴다. repository가 쓰지 않는 prefix는 붙이지 않는다.

3. 본문을 쓴다. `.github/` 등에 PR template이 있으면 그 섹션을 따르고, 없으면 다음 섹션을 쓴다.
   - `## 요약`: PR이 필요한 이유와 바뀐 내용을 2-4개 bullet로.
   - `## 변경 사항`: reviewer가 확인할 구현 변경. 외부 동작, migration, risk, 명확하지 않은 설계 선택을 강조하고 사소한 편집은 묶는다.
   - `## 검증`: 이번 session에서 실행한 command, test, manual check. 실행하지 않았으면 그렇게 적는다.
   - `## 노트`: rollout, follow-up, review hint, screenshot.
   - branch가 뒷받침하지 않는 동기나 검증 결과는 지어내지 않는다. `update logic` 같은 일반적 표현과 raw commit history 붙여넣기는 피한다.

4. 요청받았을 때만 PR을 만들거나 고친다. 요청받았으면 다시 확인받지 않고 실행한다.
   - base나 remote를 근거로 정할 수 없으면 먼저 묻는다. 근거로 정했다면 응답에 밝힌다.
   - branch가 원격에 없거나 앞서 있으면 `git push -u origin <branch>`로 먼저 push한다.
   - 열린 PR이 없으면 `gh pr create --base <base> --title ... --body-file ...`, 있으면 `gh pr edit <number> --title ... --body-file ...`를 쓴다. 기존 본문에 사람이 쓴 내용은 남긴다.
   - 끝나면 PR URL과 title·body를 보여준다. draft만 요청받았으면 title과 body를 Markdown으로만 준다.
