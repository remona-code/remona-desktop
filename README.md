<div align="center">
  <img src="assets/icon.png" width="104" height="104" alt="reMona Desktop logo">

  <h1>reMona Desktop</h1>

  <p><strong>An open-source desktop workspace for AI chat and coding agents.</strong></p>

  <p>Choose a model, open a project, and review the agent’s changes alongside your terminal and Git tools.</p>

  <p>
    <a href="https://github.com/remona-code/remona-desktop/releases/latest"><strong>Download for Windows</strong></a>
    &nbsp;·&nbsp;
    <a href="#run-from-source">Run from source</a>
    &nbsp;·&nbsp;
    <a href="#screenshots">Screenshots</a>
    &nbsp;·&nbsp;
    <a href="https://remona.net">reMona Platform</a>
  </p>
</div>

![reMona Desktop Coder workspace with a project task, two changed files, and an inline Git diff](screenshots/coder.png)

*Coder and the built-in Git panel, shown on a sample project in reMona Desktop 0.9.22.*

## What you can do

| Workspace | What it does |
| --- | --- |
| **Chat** | Get streaming answers to questions about code and technical topics. Choose a model from a provider you configure. |
| **Coder** | Open a local project and give the agent a task. Follow its tool calls, review file diffs, and revert changes with checkpoints. |
| **Terminal and Git** | Inspect command output and review changes from the same workspace. |
| **Browser and search** | Open pages in the embedded browser or use built-in web search with a configurable backend, including self-hosted SearXNG. |
| **Project rules and tools** | Guide the agent with `AGENTS.md`, define reusable workflows with `SKILL.md`, and connect tools through MCP. Use subagents for tasks that can run in parallel. |

## Screenshots

These screens use a demo profile in the current source build.

### Chat

Ask about a piece of code and get an answer with a copyable code block.

![Chat showing a TypeScript example for handling an empty API response](screenshots/chat.png)

### Model settings

Add a provider, configure its API endpoint, and choose which models appear in the workspace.

![Model settings showing a local model server, its endpoint, and two enabled demo models](screenshots/settings-models.png)

## Get started

**Windows installer.** Download the `.exe` from the [latest GitHub release](https://github.com/remona-code/remona-desktop/releases/latest). The release notes list system requirements and the SHA-256 checksum. The source on `main` can be newer than the installer.

**macOS and Linux.** Run the app from source or [build a package](#build-installers) for your operating system.

1. Open **Settings → Model settings** and add a [model provider](#connect-a-model).
2. Pick a model in **Chat** and send a message to check the connection.
3. To work on code, open a project folder in **Coder** and give it a task. For example, try: “Find why this test fails, propose a fix, and run the test after applying it.”
4. Review the file diff and test output in the workspace.

## Connect a model

| Provider | Setup |
| --- | --- |
| **[reMona Platform](https://remona.net)** | Sign in through OAuth or enter a reMona API key. |
| **Your own API** | Enter the base URL for a Chat Completions (`/v1/chat/completions`) or Messages (`/v1/messages`) compatible endpoint. Enter the endpoint credentials when required. The Messages preset requires an API key. |
| **Local model server** | Start a compatible server on your machine and use its base URL in reMona, for example `http://127.0.0.1:11434/v1`. |

## Run from source

Install Git and Node.js with npm. The project’s CI uses **Node.js 22**.

```bash
git clone https://github.com/remona-code/remona-desktop.git
cd remona-desktop
npm ci
npm start
```

### Build installers

Run the command for your target platform from the project directory.

| Platform | Command | Output |
| --- | --- | --- |
| Windows | `npm run build:win` | NSIS installer |
| macOS | `npm run build:mac` | DMG and ZIP |
| Linux | `npm run build:linux` | AppImage and DEB |

The macOS build runs on macOS. See the [macOS packaging guide](docs/MAC-KURULUM.md) for architecture and signing details.

### Test a provider connection

Copy [`.env.live.example`](.env.live.example) to `.env.live` and fill in your compatible Chat Completions endpoint, API key, and model. Then run:

```bash
npm run check:live
```

## Security and privacy

The Electron renderer runs in a sandbox. Privileged local operations go through the main process, and reMona uses the operating system’s secret store when available. A hosted model provider receives the requests you send to it. For details on credentials, network protections, update verification, and vulnerability reporting, see the [security policy](SECURITY.md).

## Contribute

Report bugs or propose features in [GitHub Issues](https://github.com/remona-code/remona-desktop/issues). For bug reports, include your operating system, app version, and the steps to reproduce the issue. Use the [security policy](SECURITY.md#5-reporting-a-vulnerability) for security reports.

reMona Desktop is licensed under the [MIT License](LICENSE.txt). See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for bundled dependencies.
