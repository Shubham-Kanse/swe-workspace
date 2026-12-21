# SWE Workspace

A local software engineering workspace that brings repositories, an IDE, Git, terminals, and existing AI coding agents into one interface.

## Quick start

- Node.js 24 LTS is recommended (22.12 or newer is supported), with npm 10 or newer.
- Git and a POSIX shell are required. Use macOS or Linux, including WSL 2 on Windows.
- Linux installations require Python 3, a C/C++ compiler and make to build the native terminal dependency. On macOS, install the Xcode command line tools if the native dependency needs to build from source.

```sh
git clone https://github.com/Shubham-Kanse/swe-workspace.git
cd swe-workspace
npm ci
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) in a modern browser. Add a repository with the Open repository button. The editor, local search, Git tools and terminal can be used without creating an AI account.

For the built app:

```sh
npm run build
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). The local backend runs with the frontend in both modes. Keep the server on loopback because it can read and modify local files and run commands.

## Agents

Install any of the coding-agent CLIs you want to use on the device and ensure the executable is on your PATH. The workspace detects available agents automatically.

| Agent | Executable |
| --- | --- |
| Codex | `codex` |
| Claude Code | `claude` |
| Kiro | `kiro-cli` |
| Cursor | `cursor-agent` |
| OpenCode | `opencode` |

Use the Accounts area to sign in to supported agents and Settings to choose the default provider for inline AI actions. Agent CLI installations, credentials and model availability are device-specific. No API key needs to be added to this repository.

The workspace layout is stored in the browser. Session transcripts and terminal history are stored locally under `~/.swe-workspace/`. Skills and MCP configuration use the agents' local configuration directories. These are not part of the checkout.

## Validation

```sh
npm run check       # TypeScript checks for the browser and local server
npm run build       # Production build
npm test            # Build and exercise the local API and native terminal
npm run audit       # Check installed dependencies against npm advisories
```

The smoke test creates an isolated temporary repository and home directory. It exercises repository access, Git diffs, request-origin protection, path containment, and a real local terminal without signing in to an agent or modifying user repositories.

## Project structure

- `src/` — React workspace, shared beUI components, editor, Git and agent interfaces.
- `server/` — Vite plugins handling local repositories, code intelligence, terminal sessions, agent CLIs, skills, MCP, accounts and usage.
- `scripts/` — native terminal preparation and smoke tests.

UI components are adapted from [beUI](https://beui.dev/) and stored in this repository under the [beUI MIT license](LICENSE.beui.txt). Canvas UI theme and surface attribution are included in [LICENSE.canvas-ui.md](LICENSE.canvas-ui.md). The bundled Geist fonts retain their [license](src/assets/GEIST-LICENSE.txt).
