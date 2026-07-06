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

여기서 `source.path`는 marketplace snapshot root 기준 상대 경로다. 그래서 `wibaek/plugins`를 marketplace로 등록한다면 plugin bundle도 같은 repo 안에 있어야 한다.

## Repo 운영 방식

현재 의도한 역할 분리는 다음과 같다.

```text
wibaek/skills
  skills/
    general/
    personal/
    wibaek-review/

wibaek/personal-skills
  skills/
    adr-writer/
    benchmark-prd-scout/
    git-commit-writer/
    github-pr-writer/
    python-starter/
    ts-starter/
    superpowers/

wibaek/plugins
  .claude-plugin/
    marketplace.json
  .agents/
    plugins/
      marketplace.json
  wibaek-review/
    .claude-plugin/
      plugin.json
    .codex-plugin/
      plugin.json
    skills/
      wibaek-review-scan/
        SKILL.md
```

`wibaek/skills`와 `wibaek/personal-skills`는 skill source of truth다. `wibaek/plugins`는 Codex와 Claude Code plugin marketplace, 그리고 plugin bundle 배포용 repo다.

## 왜 Plugin Bundle을 따로 둔다

Marketplace manifest만 `wibaek/plugins`에 두고 실제 plugin content를 `wibaek/skills`에 두는 구조는 피한다. Git marketplace는 snapshot 단위로 받아지기 때문에 sibling repo인 `wibaek/skills`를 상대 경로로 안정적으로 참조할 수 없다.

따라서 `wibaek/plugins` 안에는 marketplace manifest와 실제 plugin bundle이 함께 있어야 한다.

```text
wibaek/plugins
  .agents/plugins/marketplace.json
  .claude-plugin/marketplace.json
  wibaek-review/.codex-plugin/plugin.json
  wibaek-review/.claude-plugin/plugin.json
  wibaek-review/skills/...
```

## 업데이트 흐름

1. source of truth repo에서 skill을 수정한다.
2. plugin으로 배포할 skill 묶음을 `wibaek/plugins/<plugin-name>/skills/` 아래로 복사하거나 동기화한다.
3. 필요하면 `<plugin-name>/.codex-plugin/plugin.json`의 `version`, 설명, metadata를 갱신한다.
4. JSON manifest를 검증한다.

```text
jq . .agents/plugins/marketplace.json
jq . .claude-plugin/marketplace.json
jq . wibaek-review/.codex-plugin/plugin.json
jq . wibaek-review/.claude-plugin/plugin.json
```

5. `wibaek/plugins` repo를 commit/push한다.
6. Codex에서 marketplace를 refresh 또는 upgrade한 뒤 plugin을 설치 또는 갱신한다.

```text
codex plugin marketplace add wibaek/plugins --ref main
codex plugin marketplace upgrade wibaek-plugins
codex plugin add wibaek-review@wibaek-plugins
```

이미 marketplace가 등록되어 있으면 `add` 대신 `upgrade` 또는 UI refresh를 사용한다.

## 주의할 점

Plugin root와 marketplace root는 다르다. Marketplace root는 `.agents/plugins/marketplace.json`을 가진 repo 또는 디렉터리이고, plugin root는 `.codex-plugin/plugin.json`을 가진 디렉터리다.

`source.path`는 marketplace root 기준이다. `../skills` 같은 외부 repo 참조를 운영 방식으로 삼지 않는다.

`openai.yaml`은 현재 이 repo 운영에 필요하지 않으므로 추가하지 않는다.

Raw skill 배포와 plugin marketplace 배포를 섞지 않는다. skill source repo는 원본 관리용이고, plugin repo는 Codex marketplace에서 설치 가능한 bundle 관리용이다.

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
