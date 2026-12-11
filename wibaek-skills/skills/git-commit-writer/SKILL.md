---
name: git-commit-writer
description: Conventional Commit 메시지를 작성한다. commit 생성, commit message 제안이 필요할 때 사용한다.
---

# Git Commit Writer

실제 git 상태를 기준으로 명확한 Conventional Commit 메시지를 작성한다. 안전한 staging, 정확한 scope, 최소한의 commit body를 우선한다.

## 워크플로우

1. 메시지를 제안하기 전에 repository 상태를 확인한다.
   - `git status --short`를 확인한다.
   - 먼저 `git diff --cached`로 staged diff를 검토한다.
   - 수정된 모든 파일이 하나의 commit에 속한다고 가정하지 않는다.

2. 관련 없는 작업을 보호한다.
   - 요청된 작업과 무관한 사용자 변경은 commit에 포함하지 않는다.
   - worktree에 여러 관심사가 섞여 있다면 commit 분리를 권한다.

3. 파일명만 보지 말고 동작 기준으로 commit 의도를 추론한다.
   - `feat`: 보이는 기능 또는 동작 기능 추가
   - `fix`: bug 또는 regression 수정
   - `refactor`: 동작 변경 없는 내부 구조 개선
   - `docs`: 문서 업데이트
   - `test`: test 추가 또는 조정
   - `chore`: tooling, config, dependencies, CI, maintenance
   - `style`: formatting 또는 비기능적 스타일 정리
   - `design`: frontend design, styling, visual UX 변경
   - `perf`: performance 개선

4. 명확성이 좋아질 때만 scope를 선택한다.
   - `auth`, `payment`, `readme`, `ci`처럼 package, feature, domain, subsystem 이름을 우선한다.
   - 변경이 작거나 repository 전체에 걸쳐 있으면 scope를 생략한다.

5. commit message는 다음 형식으로 작성한다.
   - `<type>: <subject>`
   - `<type>(<scope>): <subject>`
   - subject는 간결하고 구체적으로 작성한다.
   - 마침표로 끝내지 말고, `update`, `fix bug`, `changes`처럼 모호한 subject를 피한다.

6. 실제로 도움이 될 때만 body를 추가한다.
   - 명확하지 않은 reasoning, tradeoff, migration, multi-step fix에는 body를 사용한다.
   - body는 짧게 유지하고 변경이 왜 중요한지 설명한다.
   - subject와 body는 빈 줄로 분리한다.

## 예시

- `feat(auth): 로그인 만료 토큰 재발급 API 추가`
- `fix(payment): 결제 승인 실패 시 중복 요청 방지`
- `refactor(user): 회원 조회 서비스 책임 분리`
- `docs(readme): 로컬 실행 방법 보완`
- `test(order): 주문 취소 케이스 테스트 추가`
- `chore(ci): PR 검사 워크플로우 정리`

필요할 때는 body를 사용한다.

```text
feat(webhooks): 주문 이벤트에 order_id 필드 추가

기존 연동사는 id로 주문을 식별하므로 필드명을 바로 바꾸면 주문을 찾을 수 없다.
v1에서는 id와 order_id에 같은 값을 보내고, v2에서 id를 제거한다.
```
