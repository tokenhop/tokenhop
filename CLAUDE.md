# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

tokenhop (`tokenhop-app`) — a local AI routing gateway + Next.js dashboard. It exposes one OpenAI-compatible endpoint (`/v1/*`) and routes traffic across 40+ upstream providers with format translation, model-combo fallback, multi-account fallback, OAuth/API-key credential management, token refresh, and quota/usage tracking.

Two published artifacts live in this one repo:

- The **dashboard + gateway** (root `package.json`, `tokenhop-app`) — the Next.js server that does the actual routing.
- The **CLI launcher** (`cli/`, published to npm as `tokenhop`) — a separate package that installs/starts the server and manages the tray. It has its own `package.json`, version, and build.

The code lives in `src/` (Next.js app + dashboard/compat APIs), `open-sse/` (the provider-agnostic routing/translation engine), `cli/` (the launcher package), and `tests/`.

## Branching & releases

**Read [`RELEASING.md`](RELEASING.md) before creating a branch, opening a PR, or cutting a release.** It defines the current trunk, which branch each change targets, backports, and the release steps. Never open "sync master into …" PRs.

## Commands

Dashboard/gateway (run from repo root):

```bash
cp .env.example .env
npm install
npm run dev                        # dev (Turbopack, http://localhost:20127)
npm run build && npm run start     # production from source, port 20127; `npm run start -- --port 20128` to change it
```

- `next dev` refuses to start without `TOKENHOP_DEV_ALLOWED_ORIGINS` (`localhost` for local-only; add the hostname you open the dashboard from, e.g. a Tailscale `*.ts.net` host, or its HMR websocket is blocked). `.env.example` sets `localhost`.
- Bun variants: `npm run dev:bun` / `build:bun` / `start:bun`.
- Ports: the repo's `dev`/`start` scripts use **20127**; the Docker image and CLI launcher default to **20128**. Dashboard at `/dashboard`, API at `/v1`.
- Lint/format: `npm run lint` (Biome for JS/JSON/CSS, markdownlint + Prettier for Markdown/YAML, ShellCheck), `npm run lint:fix`, `npm run format`. Config: `biome.json`, `.markdownlint.json`, `.prettierrc`. Many legacy a11y/React rules are warnings, not errors — don't add new ones. Import sorting is off on purpose: translators self-register via import side effects, so import order matters.
- Git hooks (lefthook, auto-installed by `npm install`): pre-commit formats + lints staged files, commit-msg runs commitlint (Conventional Commits), pre-push runs full lint. Bypass once with `--no-verify`.
- CI: `.github/workflows/ci.yml` (Vitest, provider/alias/OAuth baselines, `next build`), `lint.yml`, `pr-title.yml`, `i18n-translate.yml` (translation bot PR; see Dashboard i18n below). Node version pinned in `.nvmrc`.

CLI package (`cli/`):

```bash
npm run cli:pack       # build + npm pack from root
cd cli && npm run dev  # nodemon watch
```

Tests (vitest, in `tests/`, an **independent** ESM package; root `npm test` runs it with the Node version check, same as CI):

```bash
npm install                             # ROOT deps first — tests import from src/ which needs `open`, `undici`, etc.
cd tests && npm install                 # then tests' own deps (vitest) → tests/node_modules (allowed by tests/.gitignore)
npm test                                # (from root) full Vitest run used in CI
npx vitest run                          # all tests; auto-discovers tests/vitest.config.js
npx vitest run unit/capabilities.test.js   # single file (path relative to tests/)
```

> **Run tests on the `.nvmrc` Node version** (`nvm use`, `fnm use`, or `mise exec node@$(cat .nvmrc) -- npm test`). CI uses it, and the SQLite driver depends on the Node major: better-sqlite3 below 24, node:sqlite from 24. The drivers bind parameters differently (better-sqlite3 rejects numbered `?N` with array binds; use positional `?`), so a query can pass locally on another major and fail in CI. Root `npm test` fails on a major mismatch, and a direct `npx vitest` warns (`tests/setup/nodeVersionGate.js`).
>
> `vitest.config.js` resolves the `open-sse`/`@/` aliases from the repo root regardless of where vitest lives.
>
> **Always run tests via `npm test`, from `tests/`, or with `-c tests/vitest.config.js`.** Never use another vitest config. That config's setup moves `HOME`/`DATA_DIR` to a temp dir; without it the CLI-tool tests write to and `rm -rf` under your real home (one run deleted a real `~/.config`). The root `vitest.config.mjs` re-exports it so a bare root `npx vitest` is safe, and tests that touch the home dir must go through `tests/helpers/isolatedHome.js`, which throws when `HOME` isn't isolated.
>
> **Runs are isolated by default.** Every test file gets its own temp `DATA_DIR`/`HOME` (`tests/setup/`, forks pool), so your real data dir is never touched and no `DATA_DIR=$(mktemp -d)` prefix is needed. Only `translator/real/**` under `RUN_REAL=1`/`RUN_E2E=1` uses the real data dir. Guarded by `unit/test-data-isolation.test.js`; details in `tests/README.md`.
>
> Live-network tests are env-gated (`RUN_REAL=1` / `RUN_E2E=1`); they skip without credentials.

- `*.real.test.js` under `tests/translator/real/` make live provider calls — skip unless credentials are set.
- Regression baselines: `tests/__baseline__/verify-*.mjs` compare against committed snapshots (providers, aliases, OAuth URLs). Run these after touching provider registry / alias logic.

## Architecture

Request flow, fallback, OAuth and persistence are in the sections below. Read [`open-sse/AGENTS.md`](open-sse/AGENTS.md) before editing anything under `open-sse/`. That file covers the routing and translation engine, including how to add a provider, executor, or translator.

### Request flow (the thing to understand first)

`src/app/api/v1/*` route (Next rewrite maps `/v1/*` → `/api/v1/*` in `next.config.mjs`)
→ `src/sse/handlers/chat.js` (parse, combo expansion, account-selection loop)
→ `open-sse/handlers/chatCore.js` (detect source format, translate request, dispatch to executor, retry/refresh, stream setup)
→ `open-sse/executors/*` (per-provider upstream call; `default.js` handles any OpenAI-compatible provider)
→ `open-sse/translator/*` (client format ↔ provider format)
→ SSE back to client.

`src/sse/` is the app-side entry glue; `open-sse/` is the provider-agnostic engine (also usable standalone). Cross that boundary consciously.

With users & teams on, `handlers/chat.js` first resolves the caller via `resolveGatewayAuth` (`src/lib/auth/gatewayAuth.js`) into a frozen principal, and everything after reads through it (see "Users & teams" below).

### Users & teams (multi-user)

Docs: user guide in `gitbook/content/en/users/`; design in `docs/users/` (local only; `docs/` is gitignored).

- **Switch:** `isMultiUserEnabled()` in `src/lib/users/featureSwitch.js` is the only reader of `TOKENHOP_MULTI_USER` (`on`/`off`; else the stored `multiUserEnabled` setting; default off). Off = today's single-user install. New routes start with `const hidden = await requireMultiUser(); if (hidden) return hidden;` (404 while off). Activation is restart-only; irreversible migrations (key hashing, credential encryption, owner bootstrap) run only with it on, after a backup.
- **Data model** (`src/lib/db/schema.js`, repos in `src/lib/db/repos/`): `users` (`instanceRole` owner|admin|user|pending, `sessionVersion`), `identities` (password/oidc/saml, linked by issuer+subject, never email), `workspaces` (personal|shared; a **Default** shared workspace holds legacy data), `memberships` (owner|manager|member|viewer, source manual|invite|idp). Connections, nodes, combos, aliases, custom/disabled models and workspace settings carry `workspaceId`; proxy pools and pricing stay instance-wide. `tests/unit/tenancy-guard.test.js` fails on any unclassified table (`src/lib/db/tenancy.js`).
- **Sharing and limits:** `connectionGrants` share a connection with a workspace or user (`src/lib/users/grants.js` blocks subscription-OAuth by default per ADR-0006); `budgets` scope key|user|membership|workspace|grant (`src/lib/users/budgets.js`); `auditEvents` via `src/lib/users/audit.js` (deny-by-default field allow-list, never secrets).
- **Keys at rest:** gateway keys are stored hashed (`keyHash`, HMAC keyed from the master key; `src/lib/auth/apiKeyPrincipal.js`, `src/lib/security/masterKey.js`). Credentials are envelope-encrypted (`src/lib/security/envelope.js`): master key (KEK: `TOKENHOP_MASTER_KEY` or `DATA_DIR/keys/master`) wraps one DEK per workspace in `workspaceKeys`. Rotation: `src/lib/security/keyRotation.js`, CLI `tokenhop keys rotate`. Never log, export or return key material.
- **Request principal:** `resolveGatewayAuth` hashes the bearer key → `resolveApiKey` → principal `{ workspaceId, userId?, apiKeyId, scopes }` (also CLI/local owner and the internal MITM credential, loopback only). An invalid presented key is 401 with no fallback. `authorizeGatewayTarget` enforces the key's allowed models/combos. `src/lib/auth/gatewayResources.js` (`getGatewayConnections`, `getGatewayCombos`, …) returns only the workspace's own resources plus active grants, so the account-fallback loop in `src/sse/handlers/chat.js` never sees other workspaces. Rotation/lock state keys on `workspaceId`.
- **Budgets and usage:** `src/sse/services/budgetGuard.js` checks every level (key → user → membership → workspace, plus the routed grant) and reserves an estimate before the upstream call; over budget → 429. Actual usage settles via `onUsageCommitted` (`src/lib/usage/usageCommitted.js`) and is attributed to workspace, user, key and grant.
- **Dashboard sessions:** HS256 JWT in `auth_token` with `sub`/`sv`/`sid`; `sv` is checked against `users.sessionVersion` (`src/lib/users/session.js`), so disable/role/password changes revoke at once. Use `getPrincipal()` + `can(principal, capability)` (`src/lib/users/principal.js`), never path lists.

### Translator engine (`open-sse/translator/`)

- Pivots through **OpenAI as the intermediate format**. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double-hop. Prefer a direct route for fragile pairs (thinking blocks, tool ids, non-base64 images, `is_error`).
- Translators **self-register** via `register(from, to, reqFn, resFn)` as an import side effect — a new translator file MUST be imported in `open-sse/translator/index.js` or it never runs.
- Never hardcode role/block/model strings — use `open-sse/translator/schema/` and `open-sse/config/` constants. Config-driven and DRY is enforced by convention here.

### Provider registry (`open-sse/providers/registry/*`)

- One file per provider. `providers/registry/index.js` is a **hand-maintained** static import list — after adding `registry/{id}.js`, add its import and array entry there. No generator exists.
- Add a provider: copy `providers/REGISTRY_TEMPLATE.js` to `providers/registry/{id}.js` and list its models in that file's `models` array. `PROVIDERS` and `PROVIDER_MODELS` are built from the registry (`providers/index.js`); `config/providers.js` and `config/providerModels.js` only re-export them with helpers. Only add an executor for non-OpenAI-compatible upstreams.

### Persistence

State is **no longer `db.json`**. It's a SQLite layer under `src/lib/db/` with an adapter fallback chain (`driver.js`): `bun:sqlite` → `better-sqlite3` (optional native dep) → `node:sqlite` (Node ≥22.5) → `sql.js` (pure-JS fallback, always works). `better-sqlite3` is deliberately in `optionalDependencies` so install never fails without build tools.

- Persistence lives in `src/lib/db/index.js`; per-entity logic lives in `src/lib/db/repos/*`. Schema/migrations in `src/lib/db/migrations/`.
- DB file location resolves via `src/lib/db/paths.js` (`DATA_DIR`, else `~/.tokenhop/`, or a legacy data dir that already exists; see `src/lib/dataDir.js`).
- Import persistence APIs, including usage and request logs, from `@/lib/db/index.js` when it re-exports them. It doesn't re-export everything (e.g. budgets, hub keys), and much users & teams code imports `repos/*` and `helpers/*` directly. All of them use the same SQLite DB under `DATA_DIR`. `usage.json` is a one-time migration source for legacy installs.

### RTK token saver (`open-sse/rtk/`)

Post-translate savers, run on the final request body just before dispatch (order in `open-sse/AGENTS.md`). RTK compresses `tool_result` content in-place to cut tokens. **Fail-open**: any error returns null and leaves the body untouched — never throw out of them. Skips `is_error`/`status:"error"` results to preserve traces.

### Dashboard i18n (`public/i18n/literals/`)

- `src/i18n/runtime.js` translates visible DOM text by exact lookup in `public/i18n/literals/<locale>.json`: 34 locales, keyed by the English source string, key-sorted. A missing key renders in English, so untranslated strings never break the UI. `scripts/i18n-literals.mjs` extracts the literals and reports missing keys, orphaned keys and placeholder drift.
- **Don't translate in feature PRs.** After dashboard source lands on master, `.github/workflows/i18n-translate.yml` translates the missing keys through `scripts/translate-literals.mjs`, against the tokenhop gateway with a model combo. It then opens or refreshes the `i18n/auto-translate` bot PR with auto-merge (squash) on, so it lands once the required checks pass. Only that bot writes the locale files. `tests/unit/i18n-coverage.test.js` therefore doesn't check for missing keys, only placeholder drift and the provider risk notice. Config is the repo secrets `TRANSLATE_BASE_URL`, `TRANSLATE_API_KEY`, `TRANSLATE_MODEL` and `I18N_BOT_TOKEN` (a PAT: `GITHUB_TOKEN` can't open PRs here, and PRs it opens don't trigger the required checks).
- **General Translation (generaltranslation.com) was piloted and rejected** (YAN-608). Its quality is good, it diffs per segment, and it imports existing translations for free. It bills per target locale, though: about $1 per 1K input tokens × 34 locales, so roughly $2 per fix PR and about $400 per redesign-sized batch. Its Locadex automations cost the same plus agent fees. Don't re-propose paid translation services unless pricing changes.

## Conventions & gotchas

- Plain JavaScript (ESM), no TypeScript. `@/*` path alias → `src/*` (`jsconfig.json`).
- `custom-server.js` wraps the Next standalone server to derive client IP from the TCP socket and strip attacker-controlled `X-Forwarded-For` — trusting forwarding headers only from a loopback reverse proxy, and then only the rightmost XFF hop (appending proxies like cloudflared/nginx leave the leftmost entries client-controlled). Preserve this when touching request/IP/rate-limit code.
- Security-sensitive env: `JWT_SECRET` (session cookie), `INITIAL_PASSWORD` (default `123456`, must override), `API_KEY_SECRET`, `MACHINE_ID_SALT`. [`.env.example`](.env.example) is the env contract for operator-facing variables; internal ones (peer token, build stamps, values the server or CLI passes to its child processes) are left out.
- Binary/protobuf upstreams (kiro EventStream, commandcode NDJSON) don't round-trip through OpenAI — they're handled inside their own executor, not the translator.
- Versioning, CHANGELOG, and tagging: see [`RELEASING.md`](RELEASING.md). Commit style is Conventional Commits (`fix(translator): …`, `feat(...)`).
