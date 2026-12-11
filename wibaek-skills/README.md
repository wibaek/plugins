# Wibaek Skills

Codex와 Claude Code에서 API 설계, 릴리스, Git 커밋과 GitHub PR 작성에 사용하는 스킬 모음이다.

| 스킬 | 용도 |
| --- | --- |
| `api-error-standard` | RFC 9457 기반 HTTP API 오류 응답 설계 |
| `git-commit-writer` | 변경 사항에 맞는 Conventional Commit 메시지 작성과 커밋 생성 |
| `github-pr-writer` | 브랜치 변경 사항과 검증 결과를 바탕으로 GitHub PR 제목과 본문 작성 |
| `headver` | HeadVer 제품 버전과 빌드·릴리스 흐름 설계 |
| `oauth2-standard` | OAuth 2.0 인증·인가 흐름 구현과 검토 |
| `rest-api-guidelines` | REST 리소스, HTTP 메서드, 페이지네이션과 호환성 검토 |

Codex와 Claude Code에서 GitHub 저장소 `wibaek/plugins`를 마켓플레이스로 등록한 뒤 `wibaek-skills@wibaek-plugins`를 설치하면 위 스킬을 함께 사용할 수 있다.

개별 프로젝트에 특정 스킬만 설치할 때는 이름을 지정한다.

```bash
pnpm dlx skills add wibaek/plugins --skill rest-api-guidelines --agent codex --agent claude-code
```
