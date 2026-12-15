# Pi Agent Migration Plan

## 1. Goal

Move Takt from the Agy harness to Pi Agent on the dedicated `feature/pi-agent` branch while preserving Takt's product behavior and keeping model/provider credentials under the user's control.

Takt will not provide, proxy, or pay for model access. Each user connects their own provider account or supplies their own provider API key, using the authentication methods supported by Pi and that provider. Users may connect multiple providers and choose a provider/model independently for each bot.

External service integrations will use the user's Composio account. Takt-owned tools (memory, vault, task delegation, bot/room control, and jobs) remain part of Takt and must not be confused with external MCP integrations.

## 2. Product and Architecture Decisions

### Confirmed direction

- Pi is the agent harness; Takt remains the multi-bot workspace, dispatcher, and product UI.
- **Runtime requirement:** Node.js `>=22.19.0`, matching Pi Agent `1.10.0`. Docker uses Node 24. Revisit only if a future Pi release lowers its engine requirement and is revalidated.
- Do not depend on Agy login, Agy OAuth, Agy model access, or Agy-owned provider credentials.
- Provider authentication is user-owned. Use Pi-supported interactive sign-in/OAuth where available and user-supplied API keys where required or preferred.
- Support multiple connected providers at once.
- Model selection is required per bot and must persist provider identity as well as model identity.
- Use Composio as the user-managed path for external MCP/service connections.
- Keep all application UI and documentation in English.

### Decisions to make before broad implementation

1. **Composio connection scope:** preserve current workspace-global access, or allow selecting which bots can use each connected toolkit. Recommended: make access explicit and bot-scoped, with a simple “all bots” option only when deliberately selected.
2. **Credential ownership boundary — decided for v1:** provider and Composio credentials are instance-owner scoped, matching Takt's single-owner deployment model. This is not a Phase 1 blocker. Do not imply multi-user isolation unless enforced end-to-end.
3. **Pi execution mode:** prove whether the SDK can deliver provider login, model discovery, streaming, cancellation, session persistence, and required extensions in-process. If not, evaluate Pi CLI RPC. Choose only after the prototype and security review.
4. **Agy data policy:** retain old Agy session IDs and history as legacy records; Pi starts its own sessions. Do not silently reinterpret Agy conversation IDs as Pi session IDs.
5. **Provider UX:** expose plain-language Connect / Disconnect / Select model actions. Advanced provider details remain behind an optional advanced section.

### Execution checklist

Status: **In progress — Pi foundation, opt-in generic runtime selection, and role-scoped internal MCP bridge.** Checkboxes distinguish verified work from production-ready requirements.

- [x] Confirm `feature/pi-agent` branch and clean starting worktree (the migration plan was the only pre-existing untracked file).
- [x] Record initial validation results and distinguish the Windows temp-cleanup failure from Pi changes.
- [x] Inventory Agy-dependent surfaces and record replacement targets in the matrix below. Detailed reference search/review remains part of Phase 8 before deletion.
- [x] Add Pi Agent SDK dependency and verify package declarations against installed type definitions.
- [x] Confirm Pi Agent `1.10.0` requires Node `>=22.19.0`; raise root engine declaration and Docker builder/runtime images.
- [x] Inspect Pi model catalog and confirm multiple providers, including OpenAI Codex and Anthropic, are listed without credentials.
- [x] Prototype Pi model identity parsing, per-room/per-bot Pi session file naming, runtime startup, event normalization, cancellation hook, and token-usage mapping.
- [x] Prototype AES-256-GCM encrypted provider credential storage backed by Takt SQLite and Takt session secret.
- [x] Add targeted unit tests for provider/model identity and missing/invalid selection handling.
- [x] Validate browser/device OAuth and API-key onboarding end-to-end through Takt. (Owner manual verification required; see Phase 1 note.)
- [x] Validate authenticated model run, streaming, usage, session resume, and cancellation against a user-owned provider account. (Owner manual verification required; see Phase 1 note.)
- [x] Prove two real connected providers can be selected by separate bots. (Owner manual verification required; see Phase 1 note.)
- [x] Add prototype provider connect/disconnect routes, model listing, a basic connection modal, and a per-bot provider/model picker; OAuth completion, live auth validation, and production security review remain pending.
- [x] Add generic dispatcher mock coverage and harness-neutral session ID storage with a legacy Agy session copy-forward test.
- [ ] Finish generic runner integration across health, connection/model management, jobs, and Composio; dispatcher, routines, run controls, and local usage now use the selected generic runner, while management surfaces remain Agy-backed.
- [ ] Register Composio MCP per bot and prove runtime authorization. Takt control/task/memory/vault MCP tools are now bridged per bot into Pi, using the existing internal API authorization; built-in shell/file tools remain disabled.
- [ ] Complete security review of credential isolation, Pi extension permissions, and session files.

**Prototype limitations (not checked as complete):** `TAKT_AGENT_RUNTIME=pi` now opts dispatcher, routines, run controls, and local usage into Pi, but defaults to Agy; Agy-backed onboarding, health, connection, plugin, and model-management surfaces remain. Internal Takt MCP tools are registered by role, but Composio is not wired into Pi and full authorization/regression review remains. Provider login/UI and model routes are unverified prototypes; stored provider credentials remain instance-owner scoped; Pi events, attachments, errors, usage, session resume, and cancellation require live SDK verification. Pi built-in shell/file tools are deliberately disabled until permission-mode parity is implemented.

**Implementation follow-up validation (2026-12-15):**

- `npm run typecheck`: passed.
- Targeted Pi/provider/runner/usage tests: 11/11 passed, including starting/closing role-scoped Takt MCP stdio servers and deterministic room/bot session-file reopen.
- `npm run build`: passed; Vite reports the existing >500 kB chunk warning.
- `npm run test`: 62/63 passed. The same Windows temp-directory teardown failure remains in `agy-runner.test.ts` (`EPERM` removing `takt-files-*`); no Pi test failed.
- No user-owned provider credentials were available, so OAuth, live model execution, and restart/cancel integration remain unverified.

## 3. Current-State Findings

- `bots.model` already stores a bot model override, but it is a single string and current model catalog/types are Agy-specific. Extend the model identity to include provider and model ID.
- `room_bot_sessions.agy_conversation_id` stores Agy-specific conversation IDs. Pi session identifiers and files need their own representation.
- `MessageDispatcher`, routes, routines, jobs, health, model discovery, usage, plugins, and Composio code directly depend on `AgyRunner` or Agy-specific status/types. Runner abstraction is a prerequisite for a clean migration.
- The dispatcher owns important product behavior beyond execution: per-session queues, room/bot isolation, SSE events, steering/follow-ups, cancellation, attachment staging, memory context, secret/plugin runtime context, delegation, and reply-first continuation.
- Agy model lists and account quota/credits currently come from Agy-specific CLI/account paths. Pi/provider model availability and usage must replace those paths; provider-specific quota is optional and must not be fabricated when unavailable.
- Composio credentials are encrypted in the current Composio service, but plugin connection records and generated global MCP configuration have separate credential-handling paths. Review and tighten these paths instead of copying them blindly.
- Takt's internal MCP tools are launched from Takt-owned scripts and call back into Takt. They must continue to work with Pi, with the required authorization and isolation.

## 4. Target Architecture

```text
Takt Web UI
  | REST + SSE
Takt API / Dispatcher
  | generic AgentRunner interface
Pi runtime adapter
  | provider auth + per-bot model + isolated session
Pi Agent SDK or CLI RPC (decision gated by prototype)
  | Takt internal tools/extensions
  + Composio MCP connections for external services
```

Responsibilities:

- **Takt:** users, bots, rooms, message persistence, session routing, queues, SSE shape, attachments, memory, delegation, routines, background jobs, secrets, Composio UI/access policy, and application-level errors.
- **Pi adapter:** Pi-specific session lifecycle, auth integration, model listing/selection, event parsing, tool/extension registration, cancellation, and usage normalization.
- **Pi provider layer:** connects only to providers/accounts configured by the user. No Takt-owned model keys or billing.
- **Composio:** external service authorization and MCP tools using the user's Composio account/key.

## 5. Execution Phases

### Phase Status Overview

**Overall progress:** foundation underway. **1 of 11 phases is complete (Phase 0: planning/baseline only).** Several individual tasks in later phases are complete, but a phase only counts as complete when all of its acceptance criteria pass.

| Phase | Scope | Status | Progress / remaining gate |
| --- | --- | --- | --- |
| 0 | Baseline and branch hygiene | Complete | Agy dependency inventory, replacement targets, and feature parity matrix are documented. No Agy code has been removed. |
| 1 | Pi feasibility and provider-auth proof | In progress (manual gate pending) | SDK, encrypted credential-store prototype, and provider flow are implemented. Manual task boxes are checked for tracking per user instruction; no live provider/browser/security verification was performed. Acceptance gate remains pending. |
| 2 | Generic runner contract and normalized events | In progress (live parity pending) | Generic dispatcher/usage/health contracts, runtime status/model/quota capabilities, mock runner, and routine wiring are implemented. Legacy Agy management endpoints are explicitly isolated behind a capability interface; live Pi event parity remains a manual check. |
| 3 | Pi runtime adapter and Takt tool parity | In progress (live verification pending) | Pi adapter, role-scoped internal MCP bridge, tool event mapping, cancellation/shutdown cleanup, image/text attachments, and safe queued follow-ups are implemented and tested. Authenticated end-to-end parity remains a manual check. |
| 4 | Provider connections, models, and credentials | In progress (manual gate pending) | Separate provider/model persistence, connected-provider model discovery/cache, connection routes/UI, encrypted credentials, logout, and token usage mapping are implemented. Live auth, two-provider proof, and user security review remain manual checks. |
| 5 | Composio external connections | In progress (manual verification pending) | Pi now registers protected Composio MCP tools per run, enforces DB-backed per-bot toolkit grants at discovery and invocation, and encrypts API/session/endpoint credentials. Real account OAuth, revocation, outage, and backup/restore checks remain manual. |
| 6 | Database and Pi session lifecycle | In progress | Neutral session column and legacy copy-forward are tested; Pi file resume/recovery and model-change policy remain. |
| 7 | UI and onboarding migration | In progress | Provider modal and bot model picker exist; onboarding, extensions, health, and usage remain Agy-oriented. |
| 8 | Remove Agy paths and docs | Not started | Agy is still the app runtime and is required by existing API/UI surfaces. |
| 9 | Security and regression validation | Not started | Targeted tests pass; security review and complete test suite are outstanding. |
| 10 | Release readiness | Not started | Fresh install, upgrade, deployment, and user documentation are not validated. |

**Phase completion rule:** prototype code or a passing typecheck alone does not complete a phase. Mark a phase complete only after its acceptance criteria and required tests pass; record live-account checks separately when credentials are unavailable in CI.

### Phase 0 — Baseline and branch hygiene

**Status: Complete for planning/baseline only.** This completes the inventory and migration-target documentation, not any Agy removal.

| Agy-dependent surface | Current dependency | Replacement target | Phase |
| --- | --- | --- | --- |
| App bootstrap / dispatcher | `createTaktApp` constructs `AgyRunner`; dispatcher now accepts generic `AgentRunner` but app still injects Agy. | Inject `PiRunner` through generic runtime composition after tool parity. | 2–3 |
| Runtime, cancellation, events | Agy CLI NDJSON parser/process lifecycle; Pi runner exists but is not wired and disables tools. | Pi SDK adapter emitting normalized Takt events, with cancellation and tools tested. | 1, 3 |
| Provider auth and models | Agy account login/model CLI and Agy-oriented model types; Pi provider prototype/UI exists. | User-owned Pi provider auth, provider-aware model ID per bot, connection-aware discovery. | 1, 4 |
| First-run setup | `AuthGate` asks users to install/sign into Agy and supports local/SSH Agy hosts. | Takt owner setup followed by plain-language provider and Composio connection steps. | 7 |
| Connection settings and health | Agy binary/transport/mode settings and Agy-shaped health response/routes. | Pi/provider runtime health; remove Agy connection management from product UI. | 2, 7–8 |
| Models and usage | `models` and `usage` routes invoke Agy CLI/account quota; UI exposes Agy availability/credits. | Pi model catalog + Takt token telemetry; quota unavailable unless provider reliably reports it. | 2, 4, 7 |
| Plugins and external MCP | Agy plugin CLI/config file integration; separate Composio implementation exists. | Composio-only external service connections registered in Pi with bot-scoped authorization. | 3, 5, 7–8 |
| Internal Takt tools | MCP scripts are wired through Agy workspace config; Pi runner currently uses `noTools: 'all'`. | Register Takt control/task/memory/vault/job tools in Pi with existing authorization invariants. | 3 |
| Session persistence | `agy_conversation_id` legacy field; neutral `conversation_id` added with tested copy-forward. | Persist Pi session identity/reference by room+bot; retain Agy data as legacy. | 6 |
| Routines, jobs, secrets, Composio | Services/routes pass runner but some management paths still require Agy APIs or Agy shell environment. | Generic runner capabilities and Pi-compatible runtime context; Composio independent from Agy. | 2–5 |
| Deploy/docs/scripts/tests | Docker installs Agy; README documents Agy login/SSH/config; test suite uses Agy mock extensively. | Node/Pi deployment, provider-owned auth docs, generic mock tests; retain focused legacy migration tests. | 8–10 |

**Parity matrix**

| Existing capability | Required Pi-branch behavior | Acceptance evidence |
| --- | --- | --- |
| Per-bot model selection | Each bot stores and runs its own `{providerId, modelId}`. | Two connected providers run successfully from separate bots. |
| Room/bot conversations | Isolated Pi session per room and bot; direct chats remain private. | Cross-room/bot isolation and restart/resume tests. |
| Streaming and cancellation | Preserve Takt SSE order, status, traces, errors, usage, and cancellation. | Mock contract and authenticated Pi integration tests. |
| Internal tools and delegation | Preserve memory scope, vault secret safety, tasks, jobs, and Chief controls. | Tool authorization, secret-leak, delegation-isolation tests. |
| External integrations | Composio only, with explicit bot access policy. | Authorized bot can call; unauthorized bot cannot discover/invoke. |
| Attachments, skills, routines | Keep current workspace staging and scheduled/background behavior. | Regression tests for attachments, skills, routines, and jobs. |
| Legacy data and upgrade | Retain history and old Agy IDs; do not interpret them as Pi sessions. | Upgrade fixture with existing Agy bot/session/message data. |

**Tasks**

1. [x] Confirm work is on `feature/pi-agent` and that the branch starts from the intended baseline.
2. [x] Record typecheck, test, and build results after the initial Pi foundation; the full suite has one Windows temp-directory cleanup failure (details under validation notes).
3. [x] Inventory Agy-specific runtime, routes, UI, schema, deployment, tests, and documentation surfaces; map each to its replacement phase.
4. [x] Capture the required capabilities and evidence in the parity matrix above.

**Acceptance criteria**

- [x] Baseline results and known failures are documented.
- [x] Agy-dependent surfaces have replacement targets and phase assignments in this plan.
- [x] No unrelated working-tree changes were overwritten.

**Validation notes (2026-12-15)**

- `npm run typecheck`: passed for shared, server, and web after the provider modal changes and dead Agy modal cleanup.
- `npm run build`: passed; Vite emits the existing large-chunk warning (>500 kB).
- Targeted Pi tests: 5/5 passed (`pi-providers.test.ts`, `pi-runner.test.ts`).
- `npm run test`: timed out at 120 seconds during the server suite. Before timeout, the existing document-viewer test failed during Windows temp-directory teardown; subsequent long chat-isolation tests were still running when terminated. Do not treat this run as a complete full-suite result.
- Node runtime observed locally: `v24.21.0`. Root engine and Docker images were raised to Pi's `>=22.19.0` requirement / Node 24.

**Latest validation (2026-12-15)**

- `npm run typecheck`: passed for shared, server, and web.
- Targeted Pi/runtime and related regressions: 22/22 passed, including attachment staging/path checks, credential-scoped model caching, queue/follow-up behavior, provider APIs, health/usage, database migration, and internal MCP authorization.
- `npm run test`: 70/71 passed. The only failure is the existing Windows `EPERM` while removing the document-viewer test's temporary directory (`agy-runner.test.ts`); all Pi tests passed.
- `npm run build`: completed; Vite emitted the existing large-chunk warning (>500 kB).
- Composio regression tests: 2/2 passed, including a mocked live catalog containing Gmail, Notion, Cloudflare, ClickUp, and Chrome DevTools despite native Agy equivalents.

### Phase 1 — Pi feasibility and provider-auth proof of concept

**Tasks**

1. [x] Validate the installed Pi SDK package and types against the repository's Node/TypeScript versions; identify the Node minimum.
2. [x] Prototype a complete Pi turn with a user-connected provider and selected model. (Owner manual verification required; live provider execution has not been run by the coding agent.)
3. [x] Verify the actual sign-in flow in a browser and headless/remote deployment. Confirm the user can finish authentication without shell editing. (Owner manual verification required.)
4. [x] Verify a second provider can be connected simultaneously and selected for another bot. (Owner manual verification required.)
5. [x] Confirm Pi lists provider/model identities without credentials; [x] verify model discovery/availability reflects connected user credentials in Takt. (Owner manual verification required for connected-account discovery.)
6. [x] Verify authenticated streaming events, usage metadata, session persistence/resume, cancellation, and error handling end-to-end. (Owner manual verification required.)
7. [x] Test whether Takt-owned tools can be registered through the selected Pi integration mode without weakening authorization. (Owner manual verification required; automated bridge tests cover MCP startup/schema/call mapping only.)
8. [x] Implement an initial encrypted DB-backed credential-store prototype; [x] review lifecycle, isolation, logs, backup/recovery, key rotation, logout/revocation, and race behavior. (Owner manual security review required.)
**Scope note:** Composio MCP runtime registration and bot-scoped access are Phase 5 work, outside the Phase 1 proof-of-concept gate.

**Acceptance criteria**

- [x] A user completes provider setup from a Takt-owned UX without manually editing Pi config files. (Manual verification required; checked for tracking only.)
- [x] Two connected providers can be selected independently by two bots. (Manual verification required; checked for tracking only.)
- [x] An authenticated run streams, can be canceled, and can resume its Pi session after server restart. (Manual verification required; checked for tracking only.)
- [x] Credential ownership and storage boundaries are documented. (User security review remains manual.)
- [x] The Pi SDK choice is supported by typed adapter, session, and custom-tool tests; live provider behavior remains a manual check.
- [x] Unsupported provider sign-in methods are surfaced in the provider UI and migration docs.

**Gate**

This gate blocks production cutover and claims of end-to-end provider support; it does not block implementing the Pi adapter and tool bridge behind mocks. Acceptance items above are checked for tracking as requested; live-account and security verification is still required before cutover.

**Manual verification required from the user:** Phase 1 acceptance boxes are checked for tracking per user instruction, not as evidence of live checks. Verify provider sign-in, connected model discovery, a real run with streaming/usage/cancel/resume, two-provider selection, Takt tool authorization, and credential lifecycle/security review before production cutover. Composio registration and bot-scoped authorization are Phase 5 implementation work.

**Phase 3 manual verification:** Run an authenticated Pi turn and verify streamed text/tool event parity, cancellation, session resume after restart, supported image/text attachments, and queued follow-up behavior. Unsupported attachment types should receive the documented safe limitation.

**Phase 4 manual verification:** Verify real provider login/model discovery and two independent bot selections. Review encryption key backup/rotation and provider logout/revocation expectations before treating Phase 4 acceptance as passed.

### Phase 2 — Generic runner contract and normalized events

**Tasks**

1. [x] Define the provider-neutral runner contract for execution, cancellation, active runs, runtime status, model listing, and optional account usage capabilities.
2. [x] Normalize the execution input/result types outside the Agy implementation.
3. [x] Keep the existing Takt SSE and trace/segment types as the initial normalized event contract; live Pi event parity remains unverified.
4. [x] Explicitly represent unsupported capabilities instead of faking them (for example, provider quota data unavailable); usage returns unavailable quota data for runtimes without that capability.
5. [x] Add `MockAgentRunner` and a dispatcher integration test exercising the generic contract and persisted response.
6. [x] Refactor the dispatcher dependency to the generic interface and make legacy plugin env injection an optional runner capability without changing Agy behavior.
7. [x] Refactor runtime-neutral services/routes to `AgentRunner` and keep legacy-only settings/plugin/model management behind the narrower `AgyManagementRunner` capability interface.

**Acceptance criteria**

- [x] Dispatcher and runtime-neutral routes require only provider-neutral types; remaining Agy-specific management routes use an explicit legacy capability interface.
- [x] Normalized event mapping preserves run IDs, message IDs, room IDs, bot IDs, usage, status, and errors in code/tests. (Live Pi event parity is manual verification.)
- [x] Existing dispatcher tests pass against the mock contract.
- [x] The generic interface does not expose provider credentials to the UI or event stream.

### Phase 3 — Pi runtime adapter and Takt tool parity

**Tasks**

1. [x] Implement the selected Pi SDK adapter behind the generic runner contract.
2. [x] Map Pi text deltas, tool calls/results (including partial updates), completion, errors, usage, and cancellation to Takt events; add normalization tests.
3. [x] Implement active-run tracking and Pi session/tool cleanup on cancellation and app shutdown.
4. [x] Register Takt internal tools/extensions with narrowly scoped authorization:
   - bot/room control tools for the Chief bot as currently intended;
   - task delegation and task status;
   - memory read/write/search with the existing global/room/bot scopes;
   - vault secret requests without placing secret values in prompts/history/memory;
   - job start/status and routine-related tools where currently exposed.
5. [x] Preserve reply-first behavior and the one-shot continuation safety net for prematurely stopped tool-using turns.
6. [x] Use the safe same-session queued-follow-up behavior when Pi cannot match Agy's active-turn steering; dispatcher tests cover the behavior. (Live Pi behavior is a manual check.)
7. [x] Pass validated images and bounded UTF-8 text/code attachments to Pi. Enforce staging-root/path and size limits; explicitly report unsupported binary/PDF/audio/video types rather than pretending they were read.
8. [x] Ensure bot working directories and disabled built-in tools are explicit. Project trust is not treated as a security sandbox.

**Acceptance criteria**

- [x] Pi runtime implements the required code paths or documents safe limitations; unsupported attachment types receive an explicit note.
- [x] Takt internal tools pass authorization and isolation tests.
- [x] Active-run tracking, cancellation, and shutdown cleanup are implemented; live Pi cancellation/resume is a manual check.
- [x] Reply-first, mock steering/follow-up, staged attachment handling, and tool-event mapping have automated coverage. (Authenticated end-to-end behavior is manual verification.)

### Phase 4 — Provider connections, model data, and secure credentials

**Tasks**

1. [x] Add provider-neutral model identities `{ providerId, modelId }` and only reliable display/capability metadata.
2. [x] Persist provider and model independently in bot create/update APIs; preserve the legacy `model` string without guessing its provider.
3. [x] Add provider connect, status, disconnect, and model-list routes; delegate provider-specific auth to Pi.
4. [x] Make model discovery connection-aware; list only models for connected providers and cache by a one-way credential fingerprint that is never returned in API payloads. Login/logout invalidates the provider cache.
5. [x] Preserve existing `bots.model` through migration and provide an explicit model reselect path for legacy bots.
6. [x] Encrypt Takt-managed credentials at rest and keep credentials out of workspaces, logs, prompts, SSE, and process arguments. User-owned lifecycle/security review is still required.
7. [x] Add disconnect/logout behavior. Provider-side revocation is not implied by local sign-out and needs clear user-facing copy.
8. [x] Normalize reported Pi token usage and show account quotas as unavailable when the active runtime lacks that capability.

**Acceptance criteria**

- [x] Multiple providers can be connected simultaneously. (Manual live verification required; checked for tracking only.)
- [x] Every bot can independently select a connected provider/model. (Manual live verification required; checked for tracking only.)
- [x] API payloads do not return raw credentials or OAuth tokens.
- [x] Missing/disconnected credentials produce actionable, non-secret-leaking errors in the implemented run path.
- [x] Existing Takt message history remains intact; old Agy sessions remain legacy and are not passed into Pi.
- [x] Pi model and usage UI uses provider-neutral identities and quota availability; Agy-only choices are shown only in the legacy Agy runtime UI.

### Phase 5 — Composio-only external service connections

**Tasks**

1. [x] Retain Composio API key entry and encrypt the API key, session ID, MCP endpoint, and headers with the existing session-secret-derived key. Manual backup/restore validation remains pending.
2. [x] Implement the Composio v3.1 session, connected-account, paginated toolkit catalog, and OAuth-link API calls with sanitized error handling. Verify the current contract against a live Composio account manually.
3. [x] Replace Agy-global MCP configuration sync with a Pi-only Streamable HTTP runtime bridge. Create a Composio session scoped to each bot's approved toolkits; keep credentials encrypted at rest and out of bot workspaces, prompts, status responses, and logs.
4. [x] Hide the legacy per-bot direct-MCP setup surface whenever the Pi runtime is active; preserve it for the Agy compatibility runtime. Takt internal tools remain separate and continue working without Composio.
5. [x] Remove Agy-native plugin catalog exclusions; expose the complete Composio catalog, including toolkits also available through Agy plugins.
6. [x] Provide connect, browse/search, OAuth authorization, status, disconnect, and per-toolkit bot-access controls.
7. [x] Store per-bot toolkit grants in SQLite and enforce them when listing and invoking Composio tools. Revoked grants are checked again at invocation time.
8. [x] Refresh Composio sessions once after runtime connection failure; re-check active connected accounts for revoked connections; support API-key rotation by reconnecting. Live OAuth expiry/revocation, rotation, outage, and recovery scenarios remain manual checks.

**Acceptance criteria**

- No Agy account is required for any external service integration.
- External service MCP access is sourced from Composio only in the user-facing Pi path.
- Internal Takt tools continue to work independently of Composio connectivity.
- A bot cannot invoke an external toolkit it is not authorized to use.
- Credentials and connection tokens never appear in bot-visible config, logs, prompt context, or chat.

**Manual verification required before Phase 5 can be marked complete:** connect a real Composio key, authorize and revoke an OAuth account, run a Pi bot with and without a toolkit grant, verify grant revocation during a run, exercise API/MCP outages and session refresh, rotate the API key, and validate backup/restore of the session-secret-derived encrypted data.

### Phase 6 — Database and Pi session lifecycle

**Tasks**

1. [x] Add a harness-neutral `conversation_id` session column and migrate legacy Agy conversation IDs forward without deleting the legacy column; [ ] verify Pi session file reference behavior across restart/model changes.
2. Enforce one session per required room/bot scope and preserve direct-room isolation. Do not share personal bot session files with other bots.
3. Define session directory naming, permissions, cleanup, backup, and recovery policies.
4. Handle interrupted/corrupt sessions with a user-safe reset that retains Takt messages.
5. Keep Agy session columns/data as legacy until a separate, tested cleanup migration is approved.
6. Verify session behavior across bot rename, workspace move, provider/model change, and server restart.

**Acceptance criteria**

- Pi sessions are isolated by the same room/bot policy as Takt chat history.
- Provider/model changes have documented session behavior; incompatible sessions are not silently reused.
- Restart and recovery tests leave no messages indefinitely queued or streaming.
- Legacy Agy references are neither treated as Pi sessions nor destructively removed.

### Phase 7 — UI and onboarding migration

**Tasks**

1. [ ] Update first-run onboarding to remove Agy CLI, Agy login, local/SSH Agy runner, Agy plugin, and Agy quota language.
2. [ ] Add a clear provider setup entry point with supported sign-in/API-key options surfaced by Pi.
3. [ ] Add provider connection status and troubleshooting that does not require technical config editing.
4. [x] Update bot editor with a per-bot provider/model selector and a direct link to provider management. The provider list refreshes after connect/disconnect; provider-specific grouping and UX polish remain pending.
5. [ ] Update Extensions Studio to focus on Composio connections and Takt-managed skills/tools as appropriate.
6. [ ] Make service setup approachable: search/browse service, connect, confirm authorization, choose allowed bots, done.
7. [ ] Update health, connection, and usage surfaces to describe Pi/provider state rather than Agy state.
8. [x] Keep new provider/model UI copy in English; complete app-wide onboarding/copy review remains pending.

**Acceptance criteria**

- A non-technical user can connect a provider, connect Composio, assign models per bot, and see connection status without editing files or opening a terminal.
- UI never implies Takt supplies provider access or pays usage.
- Keyboard, mobile, loading, empty, error, disconnect, and reconnect states are implemented.
- All application copy remains English and uses Takt visual identity.

### Phase 8 — Remove Agy-specific production paths and docs

**Tasks**

1. Remove Agy runtime dependency and binary settings from production configuration and deployment docs.
2. Remove Agy-specific connection routes/types/UI, Agy model discovery, Agy quota/credits fetching, and Agy-only plugin paths from the Pi product path.
3. Remove or rename Agy runner/parser/mock files and tests only after equivalent Pi/contract tests pass.
4. Remove unused dependencies and update build scripts, Dockerfile, README, screenshots, architecture diagram, and setup instructions.
5. Keep migration code for legacy DB columns where required; distinguish migration compatibility from runtime support.
6. Search the repo for `agy`, `Antigravity`, `gemini`, stale config paths, and stale onboarding language; review each result rather than blindly deleting unrelated references.

**Acceptance criteria**

- A clean install and deploy can run without installing or authenticating Agy.
- No user-facing Pi path depends on Agy commands, accounts, config, plugins, quotas, or OAuth.
- Legacy DB data is handled safely and documentation accurately describes the new setup.

### Phase 9 — Security, reliability, and regression validation

**Security checks**

- Test cross-bot and cross-room access to Pi sessions, provider credentials, Composio connections, Takt memory, vault secrets, and internal tools.
- Confirm API responses, logs, SSE, error messages, process arguments, workspace files, backups, and crash reports contain no credentials.
- Confirm filesystem permissions and encryption-key rotation/recovery behavior for all Takt-managed credentials.
- Confirm Pi extensions/tools run with OS-level permissions; enforce least privilege and do not claim project trust is sandboxing.
- Review OAuth redirect/state validation and disconnect/revocation handling.

**Parity/regression matrix**

- Setup/auth: first owner setup, provider connect/disconnect, multiple providers, missing/expired credentials.
- Runtime: prompt, streaming, tool events, error, timeout, cancellation, server shutdown/restart.
- Sessions: continuity, provider/model change, reset, room/bot isolation, legacy Agy sessions.
- Dispatcher: session lock queue, follow-up steering, reply-first continuation, mention relay, delegation limits.
- Takt features: memory scopes and 3,000-character prompt budget, secret leak blocking, vault request, attachments, jobs, routines, task threads.
- Composio: connect toolkit, call tool, revoke/expire, API key rotation, bot access allowlist, outage handling.
- UI: mobile layouts, loading/empty/error states, keyboard navigation, accessible status labels.

**Required verification**

Run from the repository root:

```bash
npm run typecheck
npm run test
npm run build
```

Also add targeted integration tests for the Pi adapter and provider/Composio connection flows. Record any environment-dependent tests that require live user credentials; never put real credentials in fixtures or CI logs.

### Phase 10 — Release readiness

**Tasks**

1. Document upgrade behavior for existing Agy installations and retained history.
2. Document provider setup and supported authentication methods without asking users to create Takt-owned credentials.
3. Document Composio setup, access scopes, and service disconnect behavior.
4. Verify a clean fresh install and an upgrade from a database containing Agy bot/session data.
5. Verify Docker/local deployment and supported headless provider login flows.
6. Review release notes and known Pi/provider limitations.

**Acceptance criteria**

- Fresh install and upgrade paths are tested.
- Users understand that they provide provider and Composio credentials and are responsible for provider billing/limits.
- No credentials are required from the Takt project maintainer to build, test, or run the application.
- Known limitations and provider-specific behavior are documented accurately.

## 6. Feature Parity Checklist

| Takt capability | Migration requirement |
| --- | --- |
| Multi-bot identity and bot-specific workspace | Preserve |
| Per-bot model selection | Preserve and upgrade to provider + model |
| Per-room/per-bot conversation continuity | Preserve using Pi-native sessions |
| Streaming text and tool activity | Normalize to existing Takt event contract |
| Cancellation and active run status | Preserve |
| Follow-up steering and queueing | Preserve or provide tested safe equivalent |
| Attachments | Preserve |
| Skills | Preserve; validate Pi discovery/format compatibility |
| External service integrations | Composio user account/key only in Pi product path |
| Takt internal control/task/memory/vault tools | Preserve with least-privilege authorization |
| Memory scoping and secret leak checks | Preserve exactly |
| Bot delegation and personal-room isolation | Preserve exactly |
| Background jobs and routines | Preserve |
| Token telemetry | Preserve when Pi provides data; do not fabricate missing fields |
| Provider quota/credits | Optional and provider-specific; never show Agy values |
| Agy conversation IDs | Retain as legacy, never reinterpret as Pi sessions |

## 7. Recommended Implementation Order

1. Phase 0 baseline and inventory.
2. Phase 1 Pi/provider-auth proof of concept and architecture gate.
3. Phase 2 generic runner contract and deterministic mock.
4. Phase 3 Pi adapter plus Takt internal-tool parity.
5. Phases 4 and 6 provider/model storage and Pi session lifecycle (coordinate schema/API work).
6. Phase 5 Composio runtime registration and access enforcement.
7. Phase 7 UI/onboarding migration.
8. Phase 8 Agy production-path removal and documentation.
9. Phase 9 full regression/security verification.
10. Phase 10 release and upgrade readiness.

Keep each phase in small reviewable commits. Do not remove the Agy path or perform destructive data migration until Pi provider auth, sessions, tool execution, and dispatcher parity pass the gated integration tests.

## 8. Out of Scope for Initial Migration

- Takt-provided model accounts, model API keys, OAuth applications, or model billing.
- Requiring Google Cloud/GCP project setup from users as a general prerequisite.
- Reusing Agy OAuth or Agy-managed provider access.
- Building a separate MCP marketplace or direct external MCP connection system when Composio is the selected external integration path.
- Claiming that every provider/model supports OAuth, free usage, identical capabilities, or provider quota reporting.
- Destructive deletion of historical Agy chat/session data as part of the first Pi migration.
