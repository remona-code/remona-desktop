# reMona Desktop

Open-source Agent IDE and desktop workspace for Windows, macOS, and Linux — licensed under the [MIT License](LICENSE.txt).

## Features

- **Chat & Coder Workspace** — streaming chat, multi-step local coding agent, file diffs, undo/revert checkpoints, integrated terminal, and parallel subagents.
- **Bring Your Own Provider** — connects out of the box to **reMona Platform** (`remona.net`) via OAuth or API key, plus any custom `/v1/chat/completions`, `/v1/messages`, or local (`127.0.0.1`) server.
- **Built-in Web Search & Fetch** — supports custom search endpoints, self-hosted SearXNG, and open reference backends with SSRF protection.
- **Extensible** — workspace rules (`AGENTS.md`), skills (`SKILL.md`), MCP servers (`mcp.json`), plugins, embedded browser panel, and optional desktop automation.

## Getting Started

```bash
npm install
npm start
```

### Packaging

```bash
npm run build:win
npm run build:mac
npm run build:linux
```

## Live Provider Integration Test

Copy `.env.live.example` to `.env.live` (gitignored) and supply any `/v1/chat/completions`-compatible endpoint + API key:

```bash
npm run check:live
```

## Security & Privacy

See [SECURITY.md](SECURITY.md) for the desktop security architecture, preload sandbox model, OS secret vault encryption, and SSRF protections.

## License

MIT — see [LICENSE.txt](LICENSE.txt) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
