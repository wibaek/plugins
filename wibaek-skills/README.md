# Wibaek Skills

Codex와 Claude Code에서 API 설계와 릴리스에 사용하는 기술 표준 스킬 모음이다.

| 스킬 | 용도 |
| --- | --- |
| `api-error-standard` | RFC 9457 기반 HTTP API 오류 응답 설계 |
| `headver` | HeadVer 제품 버전과 빌드·릴리스 흐름 설계 |
| `oauth2-standard` | OAuth 2.0 인증·인가 흐름 구현과 검토 |
| `rest-api-guidelines` | REST 리소스, HTTP 메서드, 페이지네이션과 호환성 검토 |

Codex와 Claude Code에서 GitHub 저장소 `wibaek/plugins`를 마켓플레이스로 등록한 뒤 `wibaek-skills@wibaek-plugins`를 설치하면 네 스킬을 함께 사용할 수 있다.

개별 프로젝트에 특정 스킬만 설치할 때는 이름을 지정한다.

```bash
pnpm dlx skills add wibaek/plugins --skill rest-api-guidelines --agent codex --agent claude-code
```
