# Takt - Agent & Contributor Guidelines

These rules apply to **all AI coding agents** (Antigravity, `agy`, Cursor, Claude Code, Codex, Copilot) working in this repository.

## 1. Strict English-Only Application UI & Codebase Copy

- **All application UI text MUST be written in English** - even when the user/developer chats with you in Indonesian or another language.
  - This includes all React components (`apps/web/src/`), buttons, modal titles, form labels, placeholders, tooltips, empty states, live tool/activity status labels (`live-activity.ts`, `LiveActivityIndicator.tsx`), toast/banner notifications, and default API error messages (`apps/server/src/`).
  - Documentation (`README.md`), code comments, identifiers, and test descriptions must also be in **English**.
- **Chat responses vs. UI copy**: Reply to the developer in the language they use in chat (e.g., Indonesian), while keeping 100% of the source code and UI strings in English. Likewise, Takt bots converse naturally in whatever language the end-user speaks in chat, while the surrounding Takt UI stays strictly in English.

## 2. Authentic Takt Brand & Visual Identity

- **Never use third-party product names or mascots** (e.g., never name components/types `Grok*` and never render Grok blob-eyes or third-party mascot clones).
- Use Takt's established visual system:
  - **Brand Mark**: Takt's 3 vertical rhythm bars + `#0099FF` beat dot (`TaktLogo.tsx`, `LiveActivityIndicator.tsx`).
  - **Bot Avatars**: Google Material 3 geometric shapes + crisp monograms (`BotAvatar.tsx`).
  - **Surface Palette**: Dark tactile surfaces (`#0A0A0A`, `#121212`, `#161616`), subtle `rgba(255,255,255,0.08)` borders, `#0099FF` primary accent, and tabular monospace metadata (`font-mono-tabular`).

## 3. Core Runtime & Privacy Invariants

- **Natural Reply-First (No Fake Template Bubbles)**:
  - Never inject hardcoded `"On it - ..."` template bubbles before a bot's turn.
  - Bots open with a genuine, concise 1-2 sentence plan in the user's language and **immediately invoke required tools in the same turn** (`dispatcher.ts` includes a 1-shot continuation safety net via `isDeferredActionPromise()` if a model stops prematurely before calling tools).
- **Personal Chat Isolation**:
  - Personal/direct bot rooms (`type === 'direct'`) belong strictly to their single bot (`room-policy.ts`, `PersonalRoomIsolationError`). Cross-bot handoffs into specialist personal threads must go through `takt_delegate_task` (`tasks` table), which sends only the explicit brief (and optional validated `knowledgeRefs`) - never unrelated private chat history.
- **Shared Memory & Secret Safety**:
  - `memory_entries` + `memory_entries_fts` (`FTS5`) enforce 3-tier scoping (`global`, `room`, `bot`). Group rooms share `room` memory with child threads; personal DMs isolate `room` memory per thread.
  - Auto-injected pinned prompt context is capped at `MEMORY_PROMPT_BUDGET_CHARS` (`3,000` chars).
  - Never allow raw API keys, tokens, or Secret Vault values to be persisted in Memory (`assertNoSecretLeak`) or echoed in chat - always route credentials through `takt-vault` (`takt_request_secret`).

## 4. Development, Build & Verification Commands

- Monorepo workspaces: `packages/shared` (`@takt/shared`), `apps/server` (`@takt/server`), `apps/web` (`@takt/web`).
- Rebuild `@takt/shared` whenever shared types in `packages/shared/src/index.ts` change.
- On Windows PowerShell where script execution policy blocks `npm.ps1`, invoke `npm.cmd` / `npx.cmd` (or `node scripts/dev.mjs`).
- Always verify changes before finishing:
  ```bash
  npm run typecheck
  npm run test
  npm run build
  ```
