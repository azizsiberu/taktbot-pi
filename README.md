# Taktbot

<h3 align="center">Self-hosted multi-bot agent workspace powered by Pi Agent</h3>

<p align="center">
  Taktbot is a self-hosted, mobile-friendly workspace where every AI specialist has its own isolated directory,
  persona rules, skills, permission policy, model selection, and persistent Pi Agent session memory, led by a
  built-in <strong>Chief of Staff</strong> bot. The default workspace name is <strong>Takt</strong>. Rename the
  name, icon, and accent from Settings.
</p>

## Highlights

- **Pi Agent built in**: Taktbot runs Pi Agent in-process (Node.js `>=22.19`, Docker uses Node 24). No external agent CLI is required.
- **User-owned model providers**: Connect any supported provider with an API key or OAuth from the Taktbot UI. Credentials are encrypted at rest in Taktbot's SQLite database.
- **Per-bot provider and model**: Give every bot an independent provider/model pair, even inside the same room.
- **Permission-aware tools**: Pi built-in read, write, edit, search, and shell tools map to each bot's permission mode and stay confined to the bot's workspace.
- **Composio external tools**: Connect a Composio account, authorize toolkits via OAuth, and grant specific toolkits to specific bots. Pi registers only authorized Composio MCP tools per run.
- **Multi-bot collaboration**: Personal DM isolation, group mention auto-relay with hop caps, private delegation threads, background jobs, routines, shared memory scopes, secret vault, and live SSE streaming/cancellation.
- **Apps**: Browse and connect external apps from the Composio catalog, review connected apps, install skills, and check Pi runtime status from the Apps screen (Explore, Your apps, Skills, Runtime).
- **Settings and sessions**: Appearance (System, Light, or Dark, plus Taktbot Blue or the bot accent), notification preferences, app lock, and per-device owner sessions you can sign out individually or all at once.
- **Custom model detection**: Custom endpoints can detect models and fill capabilities (input modalities, reasoning, context window, and max tokens) from `POST /api/pi/providers/custom/discover` before you save the connection.
- **Backup and restore**: A built-in CLI backs up SQLite, Pi session files, and bot workspaces with checksum and path-traversal validation.

## Architecture

```mermaid
flowchart LR
  UI["Web App (Vite + React 19 + Motion + Shiki)"] <-->|"REST + Room/Run SSE"| API["Taktbot Server (Hono + Node/TS)"]
  API --> D["Dispatcher / Queue / Jobs / Routines"]
  D --> R1["PiRunner: @chief (cwd: bots/chief)"]
  D --> R2["PiRunner: @coder (cwd: bots/coder)"]
  D --> R3["PiRunner: @ops (cwd: bots/ops)"]
  R1 --> P1["Pi Agent SDK + encrypted provider credentials"]
  R2 --> P2["Pi Agent SDK + encrypted provider credentials"]
  R3 --> P3["Pi Agent SDK + encrypted provider credentials"]
  R1 --> M1["Taktbot internal MCP (control, tasks, memory, vault) + authorized Composio MCP"]
  API --> DB["SQLite + Drizzle + FTS5 (data/takt.db)"]
  API --> FS["Pi sessions (data/pi-sessions) + bot workspaces (bots/<handle>)"]
```

## Monorepo Structure

```text
.
├── apps/
│   ├── server/                     # Hono API, SQLite/Drizzle + FTS5, PiRunner, Dispatcher, MCP servers
│   │   └── src/
│   │       ├── runner/             # pi-runner.ts, pi-builtin-tools.ts, pi-internal-tools.ts, pi-composio-tools.ts, queue.ts, stream-hub.ts, mock-runner.ts
│   │       ├── routes/             # bots, rooms, runs, jobs, routines, memory, composio, pi providers, health, usage
│   │       ├── services/           # dispatcher, workspace, backup, composio, secrets, memories, auth
│   │       └── mcp/                # takt-control-mcp.mjs, takt-memory-mcp.mjs, takt-vault-mcp.mjs
│   └── web/                        # React 19 + Vite + Tailwind UI
├── packages/shared/                # Shared TypeScript types and templates
├── Dockerfile                      # Multi-stage non-root Node 24 production image
├── docker-compose.yml              # Hardened deployment manifest
└── docs/pi-agent-migration-plan.md # Migration plans, parity matrix, and verification evidence
```

### Bot Workspace Layout

Each bot receives an isolated working directory at `bots/<handle>/`:

```text
bots/<handle>/
├── .agents/
│   ├── rules/persona.md
│   ├── skills/<slug>/SKILL.md
│   └── mcp_config.json
└── workspace/                      # bot-generated files and project work
```

Pi tool calls are confined to the bot's workspace. Pi runtime session files live under `data/pi-sessions/`, isolated by room and bot.

## Quick Start

### Prerequisites

- **Node.js 24** recommended (minimum `>=22.19.0`, matching Pi Agent `1.10.0`)
- npm 11+
- No external agent CLI, Google account, or provider account credentials are bundled with Taktbot

### 1. Install and Run Locally

```bash
# 1. Install workspace dependencies
npm install

# 2. Build shared types (required once on a fresh clone)
npm run build --workspace @takt/shared

# 3. (Optional) Copy environment config
cp .env.example .env

# 4. Run API server (:3001) and Vite dev server (:5173)
npm run dev
```

Windows PowerShell tip: if script execution policy blocks `npm.ps1`, use `npm.cmd install`, `npm.cmd run build`, `npm.cmd run test`, or run `node scripts/dev.mjs`.

### 2. First-Run Setup and Provider Connections

1. Open Taktbot and create the single Owner account.
2. The setup flow opens **Provider Connections** automatically. Add an API key, complete OAuth sign-in, or add a custom endpoint for at least one model provider.
3. Create or select a bot and choose its connected provider model in the bot editor, composer model picker, or right inspector.
4. Optionally open **Apps** to connect external apps and grant toolkits to specific bots.

Provider credentials are entered only in the Taktbot UI, encrypted in SQLite, and never written to bot workspaces or Pi session files. You are responsible for your provider accounts, billing, and usage limits.

### 3. Production Build and Run (Single Port)

```bash
npm run build
NODE_ENV=production npm run start
```

The server serves the API and built Web UI on port `3001` by default. Override with `PORT`, `HOST`, `TAKT_DATA_DIR`, `TAKT_BOTS_DIR`, and `TAKT_WEB_DIST`.

### 4. Backup and Restore

```bash
# Create a timestamped backup archive (SQLite + Pi sessions + bot workspaces)
npm run backup

# Point the CLI at an existing backup archive to validate and restore
npm run restore -- --input ./backups/takt-backup-<timestamp>.tar.gz --force
```

Backups include SHA-256 checksums and reject tampered archives or path traversal. Restore brings Pi sessions back from `data/pi-sessions/`. Databases created by an older runtime may still contain a leftover session-id column; restore leaves that historical column in place and new chats do not use it. Keep `TAKT_SESSION_SECRET` (or the persisted session secret) available if you need to decrypt provider credentials after restoring on another machine.

## Apps

The **Apps** screen (sidebar **Apps**, or Settings → **Apps & plugins**) is the in-app catalog for external tools:

- **Explore** browses the Composio toolkit catalog and starts a connection.
- **Your apps** lists connected toolkits and can disconnect them.
- **Skills** installs, imports, and removes `SKILL.md` skills for the selected bot.
- **Runtime** shows Pi runtime, provider, and connection status for that bot.

Connected Composio toolkits are still granted per bot. Pi registers only those authorized tools on a run.

## Settings and Owner Sessions

**Settings** covers the owner account, workspace branding, appearance, notifications, routines, model providers, the secret vault, and usage.

- Appearance (System, Light, Dark, and the Taktbot Blue or bot-color accent) is stored in the browser.
- Notification toggles for replies, routines, and mentions are stored for the signed-in owner at `GET` / `PATCH /api/preferences`.
- **Manage devices** lists owner sessions from `GET /api/auth/sessions`. Each row includes the user agent, created time, last seen time, and whether it is the current browser. `DELETE /api/auth/sessions/:id` signs out one device. `POST /api/auth/sessions/revoke-others` signs out every other device. Revoking the current session clears its cookie.
- **App lock** is local to the browser. When it is on, reopening Taktbot asks for the owner password, checked with `POST /api/auth/verify-password`. **Lock now** locks this device immediately.

## Custom Endpoint Model Detection

Provider Connections can add a custom endpoint (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`, or `mistral-conversations`). **Detect models** calls `POST /api/pi/providers/custom/discover` and does not save the endpoint.

Request body:

| Field | Required | Description |
| --- | --- | --- |
| `baseUrl` | yes | Base URL the server queries for a model list |
| `apiType` | yes | One of the five API formats above |
| `apiKey` | no | Used for this request only. Discover does not save the key |
| `providerId` | no | When set without `apiKey`, detection uses that provider's stored key |

The server requests the endpoint's model list (8 second timeout, up to 500 models). A successful detection returns `{ "source": "endpoint", "models": [...] }`. Each model includes `id`, `name`, `input` (`text`, `image`, `audio`, `video`, `pdf`), `reasoning`, `contextWindow`, `maxTokens`, and `detectionSource`.

Each capability field uses what the endpoint reported for that field. OpenAI-compatible endpoints that look like Ollama (port `11434`, or models owned by `library`) also try that server's show API for missing vision, context, and reasoning data; values filled that way still count as endpoint metadata. Any field the endpoint did not report is filled from Pi's built-in model catalog when the model id matches, and otherwise from heuristics on the model id. `detectionSource` is `"endpoint"` when the endpoint supplied at least one of those fields, and otherwise `"catalog"` or `"heuristic"`.

If the endpoint cannot be reached, returns a non-success status, or lists no compatible models, the response is `{ "models": [], "source": "fallback", "warning": "..." }`. The UI keeps manual model entry available. Capability pills in the editor can be overridden before save; those overrides are stored as `detectionSource: "manual"`. Saving uses `POST /api/pi/providers/custom` for a new endpoint and `PUT /api/pi/providers/custom/:providerId` to update one.

## Chief-First Onboarding and Permission Policies

Taktbot starts with only `@chief`. Ask it to build a specialist team, and it creates bots, workspaces, persona rules, and skills through Taktbot's internal control MCP tools. It can also delegate work through private project threads and start background jobs.

### Permission Policy Mapping for Pi Tools

| Policy | Allowed Pi built-in tools | Path and shell behavior |
| --- | --- | --- |
| `read-only` | Read, list, grep, find, search | Reads are confined to the bot workspace. No write, edit, or shell. |
| `workspace` | Read, list, grep, find, search, write, edit | File mutations are confined to the bot workspace. No shell. |
| `sandbox` | All built-in tools, including bash | All paths are confined to the workspace; destructive shell verbs are blocked. |
| `full` | All built-in tools, including bash | All paths are confined to the workspace; shell commands are still guarded against workspace escapes. |

Policy enforcement uses wrapped built-in tool definitions plus a Pi `tool_call` extension hook that blocks unauthorized or escaping calls before execution. Legacy or unknown mode values fail closed to `read-only`.

## Built-in MCP Servers

Every Pi run receives role-scoped Taktbot MCP bridges launched as short-lived stdio children and closed on completion, cancellation, error, or shutdown:

- **`takt-control`** (`@chief`): list/create/update bots, install skills, create rooms, delegate, list routines, and manage jobs.
- **`takt-tasks`**: task delegation, task status, steering, cancellation, and project thread listing.
- **`takt-memory`**: search, read, write, and pin shared memory within allowed scopes.
- **`takt-vault`**: request and resolve secrets without exposing values in model context.
- **Composio MCP**: initialized per run only when a bot has an authorized toolkit grant; authorization is rechecked at runtime and revoked connections are excluded.

## API and SSE Reference

All endpoints require the owner session cookie or configured Bearer token unless noted.

| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/health` | `GET` | Pi runtime availability/version, provider connection counts, active runs, and auth status |
| `/api/auth/status`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/logout` | `GET`, `POST` | Owner authentication lifecycle |
| `/api/auth/sessions` | `GET` | Signed-in devices for the owner (`id`, `userAgent`, `createdAt`, `lastSeenAt`, `current`) |
| `/api/auth/sessions/:id` | `DELETE` | Revoke one device session |
| `/api/auth/sessions/revoke-others` | `POST` | Sign out every session except the current one |
| `/api/auth/verify-password` | `POST` | Confirm the owner password (used by app lock) |
| `/api/preferences` | `GET`, `PATCH` | Notification preferences: replies, routines, and mentions |
| `/api/branding` | `GET`, `PATCH` | App name, tagline, and icons |
| `/api/bots`, `/api/bots/:id`, `/api/bots/:id/workspace` | `GET`, `POST`, `PATCH`, `DELETE` | Bot management, workspace metadata, persona rules |
| `/api/bots/:id/skills` and `/api/bots/:id/skills/import-url` | `GET`, `POST`, `DELETE` | Skill installation and removal |
| `/api/rooms`, `/api/rooms/:id`, `/api/rooms/:id/messages` | `GET`, `POST`, `PATCH`, `DELETE` | Room management, message history, run dispatch, live steering |
| `/api/rooms/:id/stream` | `GET` | Room SSE stream for message/run/tool/usage events |
| `/api/rooms/:id/reset` | `POST` | Reset a bot or room session and start a fresh Pi session |
| `/api/rooms/:id/export` | `GET` | Export room history as Markdown |
| `/api/runs`, `/api/runs/:runId/cancel` | `GET`, `POST` | List active Pi runs or cancel a run and close its MCP children |
| `/api/pi/providers`, `/api/pi/models` | `GET` | Provider list and models (`provider`, `refresh=1`) |
| `/api/pi/providers/custom`, `/api/pi/providers/custom/:providerId` | `POST`, `PUT` | Create or update a custom endpoint |
| `/api/pi/providers/custom/discover` | `POST` | Detect models and capabilities from a custom endpoint without saving it |
| `/api/pi/login`, `/api/pi/login/:flowId/events`, `/api/pi/login/:flowId/next`, `/api/pi/login/:flowId/respond`, `/api/pi/login/:flowId/cancel` | `POST`, `GET` | API key and OAuth sign-in flow |
| `/api/pi/providers/:providerId` | `DELETE` | Disconnect a provider |
| `/api/models` | `GET` | Connected Pi models available to bots |
| `/api/usage` | `GET` | Local Pi token telemetry and provider connection summary (no invented quotas) |
| `/api/jobs/*` | `GET`, `POST` | Start, list, inspect logs, update follow-ups, and cancel background jobs |
| `/api/tasks/*` | `GET`, `POST` | Delegated task status, steering, and cancellation |
| `/api/routines/*` | `GET`, `POST`, `PATCH`, `DELETE` | Scheduled or webhook routines |
| `/api/memory/*` | `GET`, `POST`, `PATCH`, `DELETE` | Scoped shared memory and context preview |
| `/api/secrets/*` | `GET`, `POST`, `DELETE` | Encrypted bot/global secrets and interactive secret requests |
| `/api/composio/status`, `/api/composio/catalog`, `/api/composio/connect` | `GET`, `POST`, `DELETE` | Composio connection, catalog browsing, and API key rotation |
| `/api/composio/toolkits/:slug/link`, `/api/composio/accounts/:id` | `POST`, `DELETE` | Connect/disconnect Composio toolkits |
| `/api/composio/toolkits/:slug/access/:botId` | `PUT`, `DELETE` | Grant or revoke a tool for one bot |
| `/api/backups` | - | Backups are handled by the local CLI (`npm run backup` / `npm run restore`) |

## Configuration (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3001` | HTTP server port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `NODE_ENV` | `development` | `development` or `production` |
| `TAKT_DATA_DIR` | `./data` | SQLite database and `pi-sessions/` directory |
| `TAKT_BOTS_DIR` | `./bots` | Bot workspaces root |
| `TAKT_WEB_DIST` | `./apps/web/dist` | Built Web UI directory |
| `TAKT_PRINT_TIMEOUT` | `900s` | Per-run timeout budget for Pi turns |
| `TAKT_DISABLE_AUTH` | `false` | Disable owner auth for local-only development |
| `TAKT_AUTH_PASSWORD` | *(empty)* | Optional fallback password / Bearer token |
| `TAKT_AUTH_TOKEN` | *(empty)* | Optional API Bearer token |
| `TAKT_SESSION_SECRET` | auto-generated | Session cookie and credential encryption secret; persist it for portable restores |
| `TAKT_INTERNAL_TOKEN` | random per boot | Optional override for internal MCP callbacks |

Older environment variables from a previous runtime (`TAKT_AGENT_RUNTIME`, `TAKT_AGY_*`, and `TAKT_SSH_*`) are ignored. Taktbot always runs Pi Agent.

## Security and Deployment

Because bots can read/write files inside their workspace and (when permitted) run shell commands, place Taktbot behind HTTPS (Caddy, Nginx, or Cloudflare Tunnel) or a private VPN (Tailscale). Always run as a non-root user when deploying on a server.

### Option A - Linux VPS (Node.js + PM2 or systemd)

```bash
# 1. Install Node.js 24 and clone/build Taktbot
git clone https://github.com/azizsiberu/taktbot-pi.git /opt/taktbot
cd /opt/taktbot
npm ci
npm run build

# 2. Run persistently
NODE_ENV=production PORT=3001 npm run start
```

Example systemd unit:

```ini
[Unit]
Description=Taktbot Workspace
After=network.target

[Service]
Type=simple
User=takt
WorkingDirectory=/opt/taktbot
Environment=NODE_ENV=production
Environment=PORT=3001
Environment=TAKT_DATA_DIR=/var/lib/takt/data
Environment=TAKT_BOTS_DIR=/var/lib/takt/bots
EnvironmentFile=-/opt/taktbot/.env
ExecStart=/usr/bin/node /opt/taktbot/apps/server/dist/index.js
Restart=always

[Install]
WantedBy=multi-user.target
```

### Option B - Docker Compose

The image runs Node 24 with Pi Agent built in, as non-root `uid=1001`, and persists SQLite/Pi sessions (`takt_data`) and bot workspaces (`takt_bots`). No agent CLI is installed in the container.

```bash
# 1. Build and start the container
docker compose up -d --build

# 2. Open http://127.0.0.1:3001, create the Owner account, then connect your AI provider from the UI
# 3. Check runtime and provider status
curl http://127.0.0.1:3001/api/health
```

By default `docker-compose.yml` binds to `127.0.0.1:3001` for safety. Set `TAKT_BIND_ADDR=0.0.0.0` for private-network access or place a TLS reverse proxy in front.

## Verification Commands

```bash
npm run typecheck  # shared build/typecheck + server and web typecheck
npm run test       # full server test suite (Pi runtime, providers, Composio, security, backup, delegation)
npm run build      # production builds for shared, server, and web
```

## Keyboard Shortcuts and Scripts

- `Cmd/Ctrl + K`: Command palette (new chat, apps, provider connections, usage, settings)
- `Enter`: send message (desktop); `Shift + Enter`: newline; `Ctrl/Cmd + Enter`: send on touch devices
- `Esc`: close active overlay/modal or cancel inline selection

## Disclaimer

Taktbot is an independent, self-hosted single-owner workspace. It does not provide AI accounts, model billing, or hosted credentials; connect your own provider accounts and comply with each provider's terms. Taktbot never stores provider credentials in plaintext and encrypts them at rest using the instance session secret.
