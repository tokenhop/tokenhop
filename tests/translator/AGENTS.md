# Translation Layer Tests

Tests for `open-sse/translator/`. Goals: (1) data-driven coverage of every provider/model, (2) expose bugs caused by using OpenAI as the intermediate format.

## 1. Translation layer structure (`open-sse/translator/`)

Pipeline uses **OpenAI as the intermediate format**:

- Request: `source → openai → target` (`translateRequest`)
- Response (SSE chunk): `target → openai → source` (`translateResponse`)
- If `source === target` → translation is skipped (passthrough).

Components:

- `index.js` — `translateRequest` / `translateResponse` / `register(from, to, requestFn, responseFn)` / registry.
- `formats.js` — `FORMATS` enum (openai, claude, gemini, gemini-cli, openai-responses, antigravity, kiro, cursor, commandcode, ollama, vertex).
- `request/<from>-to-<to>.js` — one-way request translation.
- `response/<from>-to-<to>.js` — one-way SSE response translation.
- `schema/` — pure data enums (no logic): `roles.js` (ROLE, GEMINI_ROLE), `blocks.js` (OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM, valid-type lists), `finishReasons.js` (OPENAI_FINISH, CLAUDE_STOP, GEMINI_FINISH), `defaults.js` (MODEL_FALLBACK, DEFAULT_IMAGE_MIME). Import via `schema/index.js`.
- `concerns/` — cross-format translation LOGIC: `chunk.js`, `usage.js`, `reasoning.js`, `thinking.js` (effort↔budget/level), `toolCall.js`, `finishReason.js` (mapping fns), `image.js`, `json.js`.
- `formats/` — per-format logic: `openai.js` (filterToOpenAIFormat), `claude.js`, `gemini.js`, `responsesApi.js`, `maxTokens.js`.

**OpenAI-bridge pitfalls** (source of most bugs): going through OpenAI easily loses `thinking`/`reasoning`, image URLs (non-base64), `input_audio`, `is_error`; tool `id`/`index` become unstable (parallel tool calls), non-text system blocks, `tool_choice:"none"`.

## 2. Test layout

| File                          | Role                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------- |
| `matrix.js`                   | Reads `PROVIDER_MODELS` → builds matrix (alias, model, targetFormat, strip, upstreamId). DRY core. |
| `coverage-all-models.test.js` | Tier 1: every model translates without throwing; strip applied correctly.                          |
| `format-roundtrip.test.js`    | Tier 2: tool id/system/parallel survive the bridge.                                                |
| `bugs-openai-bridge.test.js`  | Exposes concrete bugs (with source file:line).                                                     |

## 3. Running

Run from `tests/` (its `vitest.config.js` is auto-discovered), or from the repo root with `-c tests/vitest.config.js`. Never use another vitest config (see root `CLAUDE.md`).

```bash
cd tests
npx vitest run translator/                           # offline: translator-only files
npx vitest run translator/bugs-openai-bridge.test.js
RUN_REAL=1 npx vitest run translator/real/           # live providers; needs credentials
```

No-cred tests make NO network calls and need NO creds. Real tests (`real/`, gated by `RUN_REAL=1`) read active connections from the real data dir (`<data dir>/db/data.sqlite`), send a tiny prompt per provider through `handleChatCore`, and assert valid SSE. Account/quota errors (401/402/403/429) are treated as credential issues and skipped, not failures.

## 4. Adding a new provider → tests cover it AUTOMATICALLY

Add a provider by adding a key to `open-sse/config/providerModels.js` `PROVIDER_MODELS` (e.g. `newprov: [{ id, targetFormat?, strip?, upstreamModelId? }]`) plus its config in `open-sse/config/providers.js`.

→ `coverage-all-models.test.js` **automatically** runs for the new models with **no test edits**. `matrix.js` reads config directly.

Only add a dedicated test when a provider has a special format that does not round-trip cleanly (see §7).

## 5. Translator registration

`translator/index.js` statically imports every translator; each one calls `register()` as an import side effect. A test that calls `translateRequest`/`translateResponse` only needs to import `open-sse/translator/index.js`. A new translator file must be imported in `index.js`, or no test loads it.

## 6. Bug-exposure convention — `it.fails`

- A bug confirmed in the app but NOT yet fixed → use `it.fails(...)`.
- `it.fails` **passes while the app still has the bug**, **turns red once the bug is fixed** → a reminder to update the test (switch `it.fails` → `it` and confirm correct behavior).
- Pattern for a new bug-exposure test: real input → assert the "should-be-kept" behavior → wrap in `it.fails` + a comment with the source `file:line`.

## 7. Special formats to watch

- `kiro` (binary AWS EventStream), `cursor` (protobuf ConnectRPC), `commandcode` (NDJSON) → responses do NOT round-trip cleanly through openai; test via their executors, not just the translator.
- Single-provider-two-formats (most fragile): `opencode-go` (minimax models → claude, others openai), `github` (escalates `/chat/completions` → `/responses` at runtime), `xiaomi-tokenplan` (claude alias).
- `gemini`/`gemini-cli`: system and developer instructions accumulate in `systemInstruction.parts`; keep their order.

## 8. Current known bugs (`it.fails`)

Each row is an `it.fails` case; fixing the bug turns it red. List them with `git grep -n "it.fails("`.

| File                                     | `it.fails` case                                                    |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `bugs-claudeCode-context.test.js`        | redacted_thinking block is not silently dropped                    |
| `bugs-codexCli-responses.test.js`        | assistant has no empty tool_calls array when all names are empty   |
| `bugs-codexCli-responses.test.js`        | input_image with file_id is not used as a raw url                  |
| `bugs-gemini-cursor-commandcode.test.js` | respects client max_tokens                                         |
| `bugs-gemini-cursor-commandcode.test.js` | malformed tool arguments are not silently emptied                  |
| `bugs-kiro.test.js`                      | respects client max_tokens                                         |
| `bugs-kiro.test.js`                      | remote image url is preserved as an image, not text                |
| `bugs-openai-bridge.test.js`             | tool_result is_error flag is preserved                             |
| `bugs-toClaude-context.test.js`          | does not inject Claude Code system prompt for compatible providers |
| `bugs-toClaude-context.test.js`          | input_audio content is preserved                                   |

Fixing a bug → rerun; the matching `it.fails` test turns RED → switch it to a regular `it` and verify correct behavior.
