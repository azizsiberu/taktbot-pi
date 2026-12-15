# Pi Agent Migration Plan

## 1. Goal

Move Takt from the Agy harness to Pi Agent on the dedicated `feature/pi-agent` branch while preserving Takt's product behavior and keeping provider credentials under the user's control.

Takt does not provide, proxy, or pay for model access. Each owner connects their own provider account or API key using the authentication methods supported by Pi and that provider. Multiple providers can be connected at once, and each bot stores an independent `{providerId, modelId}` selection.

External service integrations use the owner's Composio account. Takt-owned tools (memory, vault, task delegation, bot/room control, skills, and jobs) remain part of Takt and use Takt-authorized internal MCP bridges.

## 2. Final Status

**Overall status:** production cutover complete. Takt always runs Pi Agent; Agy production paths, configuration, deployment dependencies, and UI flows have been removed. Legacy `agy_conversation_id` database columns remain only for history compatibility.

| Phase | Scope | Status | Verified evidence |
| --- | --- | --- | --- |
| 0 | Baseline and branch hygiene | Complete | Agy dependency inventory, replacement targets, parity matrix, and validation history recorded. |
| 1 | Pi feasibility and provider-auth proof | Complete (automated); live-account checks external | Encrypted credential store, provider routes, OAuth completion, API-key connect/disconnect, and deterministic provider-backed Pi runs implemented and tested. Real paid-provider OAuth/run checks require owner credentials. |
| 2 | Generic runner contract and normalized events | Complete | `AgentRunner` contract, `PiRunner`, `MockAgentRunner`, provider-neutral health/models/usage surfaces, and dispatcher integration tests. |
| 3 | Pi runtime adapter and Takt tool parity | Complete | Permission-aware Pi built-in tools, confined workspace tool definitions, tool event normalization, role-scoped internal MCP bridges, attachments, cancellation, and delegation/job integration tests. |
| 4 | Provider connections, models, and credentials | Complete (automated); live-account checks external | Provider/model persistence, connection-aware model discovery cache, encrypted AES-256-GCM credentials, logout/disconnect, secret-redaction tests, and two-provider same-room integration test. |
| 5 | Composio external connections | Complete (automated); live-account checks external | Encrypted Composio key/session data, catalog browsing, per-bot toolkit grants, runtime discovery/execution checks, revocation, timeout/outage handling, and redaction tests. |
| 6 | Database and Pi session lifecycle | Complete | Room/bot Pi session files, resume across runner restarts, mid-thread model-change recording, corrupt-session quarantine/repair, reset, and backup/restore tests including legacy `agy_conversation_id`. |
| 7 | UI and onboarding migration | Complete | Owner setup opens Provider Connections; model selectors use Pi models only; health banner, usage, right inspector, and Extensions Studio show Pi/provider/Composio status with no legacy plugin install flow. |
| 8 | Remove Agy paths and docs | Complete | Removed Agy runner/parser/mock/connection/plugin routes and UI; Docker/README/.env updated for built-in Pi and Node 24; remaining `agy_conversation_id` references are migration compatibility only. |
| 9 | Security, reliability, and regression validation | Complete (automated) | Full 81/81 server tests, typecheck, production build, zero-leak tests, MCP child cleanup tests, backup tamper/traversal rejection, and obsolete Windows EPERM Agy test removed with Agy runtime. |
| 10 | Release readiness | Complete (automated + Docker smoke); live external accounts optional | README/.env/Docker/compose/Pi plan updated, upgrade/backup guidance documented, Node 24 Docker image built and smoke-tested. Real provider/Composio account checks remain owner manual verification. |

### Final Verification Evidence (2026-12-15)

- `npm run typecheck`: passed for `@takt/shared`, `@takt/server`, and `@takt/web`.
- `npm run test`: **81/81 passed** across backup/restore, chat isolation, Composio, health/usage, jobs, memory, steering, attachments, Pi permissions/security/lifecycle/providers/delegation, session lifecycle, UI helpers, and secret vault.
- `npm run build`: passed; Vite emits the existing large-chunk advisory (>500 kB).
- Docker Node 24:
  - `docker build -t takt-pi-node24:verify .` succeeded from `node:24-bookworm-slim` builder/runtime stages with no Agy CLI installation.
  - Smoke container ran as non-root `uid=1001` on `node v24.24.0` (linux).
  - `GET /api/health` returned `status: "ok"`, `agentRuntime: "pi"`, `agentAvailable: true`, `providersConnected: 0`, `providersTotal: 44`, and `authRequired: true`.
- Pi E2E coverage uses deterministic local fake OpenAI-compatible SSE provider servers and inline Pi providers to verify streaming, tool traces, token usage, resume across runner restarts, mid-thread model switching, cancellation with MCP bridge close/orphan checks, corrupt-session recovery, and two bots on different providers in one room.
- Security coverage verified encrypted credentials and streamed/session payloads contain zero plaintext provider secrets, internal MCP child processes are closed on abort/cancel/error/completion, Composio grants are rechecked at runtime, and backup restore rejects checksum tampering and path traversal.

### External Verification Not Performed in This Environment

No real user-owned provider OAuth/API-key accounts or live Composio account were available. These remaining external acceptance checks require owner credentials and do not block the automated release gate:

- Real provider browser/OAuth login and authenticated live-provider model discovery.
- Real paid-provider text/tool run, usage reporting, and provider-specific quota behavior (quota UI correctly reports unavailable rather than inventing values).
- Real Composio account OAuth consent, live toolkit invocation, provider-side revocation, and API-key rotation against hosted Composio.

Never place real credentials in fixtures, CI logs, or repository files.

## 3. Architecture Outcome

```text
Takt Web UI
  | REST + Room/Run SSE
Takt API / Dispatcher
  | generic AgentRunner contract
PiRunner (in-process Pi Agent SDK)
  | encrypted provider credentials + per-bot provider/model + isolated session
  | permission-wrapped Pi built-in tools confined to bots/<handle>
  | Takt internal MCP bridges (control, tasks, memory, vault)
  + authorized Composio Streamable HTTP MCP toolkits
```

Responsibilities:

- **Takt:** owner auth, bots, rooms, message persistence, session routing, queues, SSE shape, attachments, memory scopes, delegation, background jobs, routines, secrets, Composio UI/access policy, backups, and application-level errors.
- **Pi adapter:** session lifecycle, encrypted provider auth integration, model listing/selection, event normalization, permission-aware tool registration, cancellation, and token usage normalization.
- **Pi/provider layer:** connects only to providers/accounts configured by the owner. No Takt-owned model keys or billing.
- **Composio:** external service authorization and MCP tools using the owner's Composio account and bot-scoped grants.

## 4. Implemented Migration Details

### Runtime and configuration

- `ServerConfig.agentRuntime` is always `'pi'`; `createTaktApp` always constructs `PiRunner` (with optional `runnerOverride` test seam).
- Removed production Agy modules/routes/mocks: `agy-runner.ts`, `agy-parser.ts`, `account-usage.ts`, `routes/connection.ts`, `routes/plugins.ts`, `services/connection.ts`, `services/plugin-connections.ts`, `runner/mock-agy.mjs`, and obsolete `agy-runner.test.ts`.
- Removed Agy plugin/MCP tools from `takt-control-mcp.mjs` and legacy plugin UI/API/types. Removed `ConnectionModal.tsx`.
- `/api/health` reports Pi runtime availability, provider counts/list, active runs, and auth requirement. `/api/models` returns connected Pi models. `/api/usage` reports local Pi telemetry and provider summary with quota explicitly unavailable.

### Permission-aware Pi built-in tools

`pi-builtin-tools.ts` wraps Pi SDK built-in tool factories and adds a `tool_call` extension policy hook so unauthorized or escaping calls are blocked before execution. All modes stay confined to the bot workspace:

| Mode | Built-in tools | Shell |
| --- | --- | --- |
| `read-only` (and legacy/unknown fail-closed alias) | read/list/grep/find/search | Disabled |
| `workspace` | read/list/grep/find/search + write/edit | Disabled |
| `sandbox` | all built-ins including bash | Enabled with path confinement and destructive-command guard |
| `full` | all built-ins including bash | Enabled with path confinement and shell guard |

### Sessions and credentials

- Pi sessions live in `TAKT_DATA_DIR/pi-sessions`, keyed by room/bot, with restrictive directory permissions and session files reopened across restarts.
- Corrupt/unreadable Pi session files are quarantined rather than blocking chat, while Takt messages remain intact.
- Mid-thread model changes are recorded in Takt; incompatible sessions are not silently misinterpreted.
- Provider and Composio credentials are AES-256-GCM encrypted in SQLite using a session-secret-derived key. Raw keys/tokens are redacted from errors, logs, SSE, and session files.
- Backup/restore CLI (`npm run backup`, `npm run restore`) archives SQLite, Pi session files, and bot workspaces with SHA-256 checksums, restore path validation, and legacy `agy_conversation_id` preservation.

### UI and extensions

- First-run auth creates the Owner account and optional Composio key, then opens Provider Connections.
- Provider Connections, model pickers, health banner, usage modal, right inspector, and Extensions Studio consume Pi model/provider status only.
- Extensions Studio's Pi & MCP tab shows runtime/provider/MCP status and Composio toolkit management; Skills tab preserves skill library install, URL import, authoring, and deletion.
- No Agy CLI/SSH/plugin/quota language remains in active application UI.

### Deployment and docs

- `.env.example`, `Dockerfile`, `docker-compose.yml`, `README.md`, Web metadata, and this plan describe Node 24 (`>=22.19.0` engine minimum), built-in Pi Agent, provider setup, Composio scopes, backup/restore, and legacy data handling.
- Docker image uses Node 24 multi-stage build, installs no agent CLI, runs as non-root `takt` (`uid=1001`), and persists `takt_data` and `takt_bots`.

## 5. Upgrade Notes and Compatibility

- Existing SQLite databases migrate forward automatically: `conversation_id` is added and legacy `agy_conversation_id` values are copied forward without deleting the legacy columns.
- Legacy Agy conversation IDs are never interpreted as Pi session IDs. Existing Takt message history remains intact; Pi starts fresh sessions under `data/pi-sessions`.
- Bots previously configured only with a legacy single-string model keep that value but require an explicit Pi provider/model reselection, preventing incorrect provider guessing.
- Legacy `TAKT_AGENT_RUNTIME`, `TAKT_AGY_*`, and `TAKT_SSH_*` environment variables are ignored. `TAKT_SESSION_SECRET` should be preserved when moving/restoring encrypted provider credentials.
- Backup archives created by this version retain legacy `agy_conversation_id` columns and include Pi sessions/workspaces. Restore validates checksums and rejects tampered or path-traversing archives before modifying live data.

## 6. Feature Parity Checklist

| Takt capability | Status |
| --- | --- |
| Multi-bot identity and bot-specific workspace | Preserved; workspaces remain `bots/<handle>` and tools are confined. |
| Per-bot model selection | Upgraded to persistent provider + model identity. |
| Per-room/per-bot conversation continuity | Preserved with Pi-native session files and restart resume. |
| Streaming text and tool activity | Normalized to existing Takt SSE/trace contract. |
| Cancellation and active run status | Preserved; cancel closes active Pi turn and internal/Composio MCP children. |
| Follow-up steering and queueing | Preserved with dispatcher queue/steering tests. |
| Attachments | Validated images and bounded UTF-8 text/code staging preserved; unsupported types documented. |
| Skills | Preserved in `.agents/skills/<slug>/SKILL.md` with UI management. |
| External service integrations | Composio-only with explicit bot grants and runtime authorization checks. |
| Takt internal control/task/memory/vault tools | Preserved through role-scoped stdio MCP bridges. |
| Memory scoping and secret leak checks | Preserved: 3-tier scopes, 3,000-char prompt budget, secret leak blocking. |
| Bot delegation and personal-room isolation | Preserved; delegation/task/job parity tested end-to-end through Pi MCP bridge. |
| Background jobs and routines | Preserved and covered by jobs/chat tests. |
| Token telemetry | Preserved from Pi reported totals; missing data is not fabricated. |
| Provider quota/credits | Optional/provider-specific; `accountUsageAvailable: false` with no invented quotas. |
| Legacy Agy conversation IDs | Retained as legacy data only; backup/restore test covers preservation. |

## 7. Remaining Owner Manual Checks

Before connecting real accounts in production, the owner should verify:

1. Connect at least two real Pi providers via API key/OAuth in Provider Connections and discover their models.
2. Assign different providers/models to two bots in one room, send a live prompt, and verify streaming text, tool traces, usage totals, cancellation, and session resume after restart.
3. Connect a real Composio account, authorize a toolkit, grant it to one bot, verify tool discovery/invocation, then revoke it and confirm subsequent calls fail closed.
4. Run `npm run backup`, restore to a fresh data directory with the same `TAKT_SESSION_SECRET`, and confirm provider credentials, encrypted Composio connection, Pi sessions, and legacy history remain accessible.
5. Follow provider billing/limits terms and report provider-specific failures with secrets removed from logs/screenshots.

## 8. Out of Scope

- Takt-provided model accounts, API keys, OAuth applications, or model billing.
- Requiring users to edit Pi global config files or install an agent CLI.
- Reusing Agy OAuth or Agy-managed provider access.
- Building a separate MCP marketplace when Composio is the external integration path.
- Claiming every provider/model supports OAuth, free usage, identical capabilities, or quota reporting.
- Destructive deletion of historical Agy chat/session data as part of the initial migration.
