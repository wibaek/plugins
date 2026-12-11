---
name: github-pr-writer
description: branch의 commit과 diff를 근거로 GitHub PR 제목과 PR body를 작성하고, 요청하면 push 후 PR을 생성하거나 기존 PR을 수정한다. PR 올려, PR 만들어, pull request 생성, PR 설명·본문 작성, branch 요약, base branch 선택, stacked PR, `gh pr create`·`gh pr edit`, repository PR template 적용이 필요할 때 사용한다.
---

# GitHub PR Writer

정확한 제목, 구조화된 body, 검증 메모를 갖춘 review 가능한 pull request로 branch를 요약한다. 추측이 아니라 git 근거를 바탕으로 작성한다.

## 워크플로우

1. git에서 PR context를 구성한다.
   - `git fetch origin`으로 원격 상태를 최신화한다.
   - `git status --short`로 uncommitted work를 확인한다.
   - 현재 branch를 식별한다.
   - base branch를 정한다. 사용자 지시가 있으면 따르고, 없으면 `gh repo view --json defaultBranchRef`의 기본 branch를 쓴다. stacked PR이면 바로 아래 부모 branch가 base다. 현재 branch의 tracking branch(`origin/<현재 branch>`)는 base가 아니다.
   - 로컬 base는 오래됐을 수 있으므로 `origin/<base>`와 비교해 branch delta를 검토한다.
   - `gh pr view --json number,url,title,body,baseRefName`으로 이 branch에 열린 PR이 이미 있는지 확인한다.

2. 정확성을 보호한다.
   - 가능하면 committed changes를 기준으로 PR을 작성한다.
   - 중요한 작업이 아직 uncommitted라면 PR 설명이 불완전할 수 있다고 말한다.
   - branch가 뒷받침하지 않는 동기, 구현 세부사항, validation result를 지어내지 않는다.

3. 간결한 PR title을 작성한다.
   - 확인 가능한 repository convention을 따른다.
   - convention이 없으면 사용자에게 보이는 결과 또는 reviewer에게 중요한 결과를 설명하는 짧고 구체적인 제목을 쓴다.
   - repository가 이미 쓰는 경우가 아니라면 불필요한 prefix를 피한다.

4. PR body 구조를 정한다.
   - repository에 PR template이 있으면 template의 섹션과 순서를 그대로 따른다. 위치는 `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/PULL_REQUEST_TEMPLATE/`, `docs/pull_request_template.md`, root의 `pull_request_template.md`를 확인한다.
   - template이 없을 때만 다음 구조를 쓴다.

```md
## 요약

- ...

## 변경 사항

- ...

## 검증

- ...

## 노트

- ...
```

5. 섹션 규칙을 적용한다.
   - `요약`: PR이 필요한 이유와 변경된 내용을 2-4개 bullet로 설명한다.
   - `변경 사항`: reviewer가 확인해야 할 구체적인 구현 변경을 나열한다.
   - `검증`: 실행한 command, 수행한 test, 완료한 manual check를 포함한다.
   - `노트`: rollout concern, follow-up, review hint, screenshot을 추가한다.
   - template을 쓸 때도 각 섹션 내용은 같은 기준으로 채운다.

6. reviewer에게 가치 있는 정보만 남긴다.
   - 외부에서 보이는 동작, migration, risk, 명확하지 않은 design choice를 강조한다.
   - 신호가 약한 편집 목록은 더 넓은 bullet로 묶는다.
   - 수정하지 않았지만 관련 있는 영역은 review 또는 rollout에 영향을 줄 때만 언급한다.

7. 요청받았을 때만 PR을 생성하거나 수정한다.
   - 사용자가 실제 PR 생성을 원하면 먼저 최종 title과 body를 준비한다.
   - base branch나 remote target을 근거로 정할 수 없으면 PR을 열기 전에 사용자에게 묻는다. 근거로 정했다면 응답에 base와 remote를 밝히고 진행한다.
   - `gh auth status`로 인증을 확인한다. 인증이 없거나 repository에 맞지 않는 계정이면 PR을 열지 않고 사용자에게 알린다.
   - branch가 원격에 없거나 원격보다 앞서 있으면 `git push -u origin <branch>`로 먼저 push한다.
   - 열린 PR이 없으면 `gh pr create --base <base> --title ... --body-file ...`로 생성한다.
   - 열린 PR이 이미 있으면 새로 만들지 않고 `gh pr edit <number> --title ... --body-file ...`로 수정한다. 기존 body에 사람이 쓴 내용이 있으면 지우지 않고 반영한다.

## 근거 수집

- commit 의도를 파악할 때는 `git log --oneline origin/<base>..HEAD`를 우선한다.
- scope를 파악할 때는 `git diff --stat origin/<base>...HEAD`와 필요한 diff 직접 확인을 우선한다.
- `검증`에는 현재 session에서 실행한 command 또는 최근 test output을 사용한다.
- validation을 실행하지 않았다면 `검증`에 명시적으로 적는다.

## 출력 규칙

- 사용자가 draft만 요청하면 title과 완성된 PR body를 Markdown으로 제공한다.
- 사용자가 PR 생성이나 수정을 요청하면 확인을 다시 받지 않고 실행한다. 실행 후 응답에 PR URL과 사용한 title·body를 보여준다.
- branch에 관련 없는 작업이 섞여 있다면 PR을 열기 전에 이를 지적하고 분리를 권한다.

## 품질 기준

- 모든 bullet이 reviewer에게 유용해야 한다.
- body는 실제 branch delta와 맞아야 한다.
- `update logic`, `improve stuff` 같은 일반적 표현보다 구체적인 명사와 동사를 우선한다.
- 요약한 설명이 더 명확하다면 raw commit history를 그대로 붙여 넣지 않는다.
