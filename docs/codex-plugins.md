# Codex Plugins 운영 메모

이 문서는 현재 로컬 Codex CLI의 `codex plugin` 명령과 이 저장소 구조를 기준으로 정리한 운영 메모다.

## 핵심 개념

Codex plugin marketplace의 설치 단위는 raw skill이 아니라 plugin이다. `SKILL.md` 파일만 marketplace에 직접 올려서 설치시키는 방식이 아니라, plugin root가 있고 그 안에서 skill 디렉터리를 가리키는 방식이다.

최소 plugin root는 보통 다음 구조를 가진다.

```text
wibaek-review/
  .codex-plugin/
    plugin.json
  skills/
    wibaek-review-scan/
      SKILL.md
```

`plugin.json`의 `skills` 필드는 plugin root 기준 상대 경로다.

```json
{
  "name": "wibaek-review",
  "version": "0.1.0",
  "description": "Engineering review workflows",
  "skills": "./skills/"
}
```

즉 MCP server, app, connector 없이 skill만 담은 plugin은 가능하다. 다만 plugin wrapper 없이 skill만 marketplace에 노출하는 구조는 사용하지 않는다.

## Marketplace와 Plugin의 차이

Marketplace는 Codex가 설치 후보 plugin 목록을 읽는 source다. GitHub repo, Git URL, local path를 marketplace source로 추가할 수 있다.

현재 CLI help 기준으로 marketplace source는 다음 형태를 받는다.

```text
codex plugin marketplace add ./path/to/marketplace
codex plugin marketplace add owner/repo --ref main
codex plugin marketplace add https://github.com/owner/repo --sparse plugins/foo
```

Marketplace root에는 marketplace manifest가 있어야 한다.

```text
.agents/
  plugins/
    marketplace.json
```

Marketplace manifest는 plugin 이름과 plugin root 경로를 연결한다.

```json
{
  "name": "wibaek-plugins",
  "interface": {
    "displayName": "Wibaek Plugins"
  },
  "plugins": [
    {
      "name": "wibaek-review",
      "source": {
        "source": "local",
        "path": "./wibaek-review"
      },
      "policy": {
        "installation": "AVAILABLE",
        "authentication": "ON_INSTALL"
      },
      "category": "Coding"
    }
  ]
}
```

여기서 `source.path`는 marketplace snapshot root 기준 상대 경로다. 이 저장소의 두 플러그인은 모두 로컬 경로로 등록한다.

## Repo 운영 방식

`wibaek/plugins`에서 Codex와 Claude Code의 marketplace 목록과 다음 플러그인을 관리한다.

| 플러그인 | 구성 |
| --- | --- |
| `wibaek-review` | 코드 리뷰 스킬과 리뷰용 MCP 서버 |
| `wibaek-skills` | API 설계, 릴리스, Git 커밋과 GitHub PR 작성 스킬 |

공개 스킬은 `wibaek-skills/skills/`에서 수정한다. 각 스킬의 참고 파일도 같은 스킬 폴더에 둔다.

## 로컬 스킬 목록 확인

스킬을 추가하거나 이름을 바꾼 뒤 저장소 루트에서 다음 명령으로 이름과 개수를 확인한다. 패키지를 내려받거나 플러그인을 설치할 필요가 없다.

```sh
sh scripts/list-skills.sh
sh scripts/list-skills.sh | wc -l
```

이 명령은 작업 트리의 `*/skills/*/SKILL.md`에서 첫 번째 YAML 헤더의 `name: skill-name`을 읽는다. 이 저장소의 소문자·숫자·하이픈 표기를 사용하며 이름이 중복되거나 헤더 형식이 맞지 않으면 실패한다.

배포 전에 Skills CLI가 실제로 어떤 스킬을 찾는지 확인할 때는 아래 명령을 쓴다. 로컬 목록에는 마켓플레이스에 등록하지 않은 폴더도 포함될 수 있다.

```sh
pnpm dlx skills add . --list --agent codex --agent claude-code
```

## 업데이트 흐름

1. 해당 플러그인의 `skills/` 아래에서 스킬과 참고 파일을 수정한다.
2. 새 버전을 배포할 때는 해당 플러그인의 Codex와 Claude Code manifest 버전을 함께 갱신한다.
3. JSON manifest를 검증한다.

```text
jq . .agents/plugins/marketplace.json
jq . .claude-plugin/marketplace.json
jq . wibaek-review/.codex-plugin/plugin.json
jq . wibaek-review/.claude-plugin/plugin.json
```

4. `wibaek/plugins` repo를 commit/push한다.
5. Codex에서 marketplace를 refresh 또는 upgrade한 뒤 plugin을 설치 또는 갱신한다.

```text
codex plugin marketplace add wibaek/plugins --ref main
codex plugin marketplace upgrade wibaek-plugins
codex plugin add wibaek-skills@wibaek-plugins
```

이미 marketplace가 등록되어 있으면 `add` 대신 `upgrade` 또는 UI refresh를 사용한다.

## 주의할 점

Plugin root와 marketplace root는 다르다. Marketplace root는 `.agents/plugins/marketplace.json`을 가진 repo 또는 디렉터리이고, plugin root는 `.codex-plugin/plugin.json`을 가진 디렉터리다.

`source.path`는 marketplace root 기준이다. `../skills` 같은 외부 repo 참조를 운영 방식으로 삼지 않는다.

`openai.yaml`은 현재 이 repo 운영에 필요하지 않으므로 추가하지 않는다.

개별 스킬만 설치할 때는 같은 저장소에서 스킬 이름을 지정한다.

```bash
pnpm dlx skills add wibaek/plugins --skill headver --agent codex --agent claude-code
```

## Claude Code 병행 배포

Claude Code marketplace manifest는 repo root의 `.claude-plugin/marketplace.json`에 둔다.

```text
wibaek/plugins
  .claude-plugin/
    marketplace.json
  wibaek-review/
    .claude-plugin/
      plugin.json
    skills/
      wibaek-review-scan/
        SKILL.md
```

Claude Code는 plugin root의 `skills/<skill-name>/SKILL.md` 구조를 그대로 읽는다. 같은 `skills/` 디렉터리를 Codex와 Claude Code가 공유하도록 Codex plugin manifest의 `skills` 값도 `./skills/`로 맞춘다.
