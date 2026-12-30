# Combos - Custom Fallback Chains

Create custom model combinations with automatic fallback. Combos let you define your own routing strategy based on cost, quality, and availability.

---

## What Are Combos?

Combos are **custom fallback chains** that you create in the dashboard. Instead of using a single model, you define a sequence of models that tokenhop tries in order.

**Example:**

```
Combo name: premium-coding
Models:
  1. cc/claude-opus-4-5-20251101 (try first)
  2. glm/glm-4.7 (if #1 quota exhausted)
  3. minimax/MiniMax-M2.1 (if #2 quota exhausted)
```

**Usage in CLI:**

```
Model: premium-coding
```

tokenhop automatically tries each model in sequence until one succeeds.

---

## Why Use Combos?

### 1. Maximize Subscription Value

```
cc/claude-opus → glm/glm-4.7 → if/kimi-k2-thinking

→ Use subscription first, cheap backup, free emergency
→ Get full value from subscriptions you already pay for
```

### 2. Minimize Costs

```
glm/glm-4.7 → minimax/MiniMax-M2.1 → if/kimi-k2-thinking

→ Start with cheapest paid option ($0.60/1M)
→ Fallback to even cheaper ($0.20/1M)
→ Emergency free tier
→ Total cost: ~$5-10/month vs $2000 on ChatGPT API
```

### 3. Ensure 24/7 Availability

```
cc/claude-opus → cx/gpt-5.2-codex → glm/glm-4.7 → if/kimi-k2-thinking

→ Always include free tier at the end
→ Never run out of quota
→ Code anytime, anywhere
```

### 4. Optimize for Quality

```
cc/claude-opus-4-5 → cx/gpt-5.2-codex → gc/gemini-3-pro

→ Best models first
→ Fallback to other premium models
→ Maintain high quality across fallback chain
```

---

## How to Create Combos

### Step 1: Open Dashboard

```
http://localhost:20128
→ Login with your password
```

### Step 2: Navigate to Combos

```
Dashboard → Combos → Create New Combo
```

### Step 3: Configure Combo

**Combo Name:**

```
premium-coding
```

**Description (optional):**

```
Subscription first, cheap backup, free emergency
```

**Select Models:**

```
1. cc/claude-opus-4-5-20251101
2. glm/glm-4.7
3. minimax/MiniMax-M2.1
```

**Drag to reorder** - Priority from top to bottom.

### Step 4: Save

```
Click "Save Combo"
→ Combo appears in model list
```

### Step 5: Use in CLI

```
Cursor/Cline/Any tool:
  Model: premium-coding
```

---

## Example Combos

### Example 1: Premium Coding (Subscription → Cheap → Free)

**Goal**: Maximize subscription value, minimize extra costs.

```
Dashboard → Combos → Create New

Name: premium-coding
Models:
  1. cc/claude-opus-4-5-20251101
  2. glm/glm-4.7
  3. minimax/MiniMax-M2.1
```

**Usage:**

```
Cursor IDE:
  Model: premium-coding
```

**Behavior:**

```
Morning (fresh quota):
  Request → cc/claude-opus-4-5 ✅

Afternoon (Claude quota out):
  Request → glm/glm-4.7 ✅ (auto switched)

Evening (GLM quota out):
  Request → minimax/MiniMax-M2.1 ✅ (auto switched)
```

**Monthly cost (100M tokens):**

```
80M via Claude Code: $0 (subscription)
15M via GLM: $9
5M via MiniMax: $1
Total: $10 + your subscription
```

**Savings**: ~99% vs ChatGPT API ($2000).

---

### Example 2: Budget Combo (Cheap → Free)

**Goal**: Minimize costs, use free tier as backup.

```
Dashboard → Combos → Create New

Name: budget-combo
Models:
  1. glm/glm-4.7
  2. minimax/MiniMax-M2.1
  3. if/kimi-k2-thinking
```

**Usage:**

```
Cline:
  Provider: OpenAI Compatible
  Base URL: http://localhost:20128/v1
  Model: budget-combo
```

**Behavior:**

```
Request → glm/glm-4.7
  ✅ Daily quota available → Use GLM ($0.60/1M)
  ❌ Quota exhausted → Try MiniMax ($0.20/1M)
  ❌ MiniMax quota out → Use iFlow (FREE)
```

**Monthly cost (100M tokens):**

```
70M via GLM: $42
20M via MiniMax: $4
10M via iFlow: $0
Total: $46 vs $2000 on ChatGPT API
```

**Savings**: 97%.

---

### Example 3: Free Combo (Zero Cost)

**Goal**: 100% free, no costs ever.

```
Dashboard → Combos → Create New

Name: free-combo
Models:
  1. if/kimi-k2-thinking
  2. oc/muse-spark-1.3-contributor-free
  3. kr/claude-sonnet-4.5
```

**Usage:**

```
Claude Desktop:
  Model: free-combo
```

**Behavior:**

```
Request → if/kimi-k2-thinking
  ✅ Available → Use iFlow
  ❌ Error → Try OpenCode Free
  ❌ Error → Try Kiro
```

**Monthly cost:**

```
100M tokens via free providers: $0
Total: $0 forever
```

**Use case**: Personal projects, learning, experimentation.

---

### Example 4: Quality First (Premium Models Only)

**Goal**: Best quality, no cheap fallback.

```
Dashboard → Combos → Create New

Name: quality-first
Models:
  1. cc/claude-opus-4-5-20251101
  2. cx/gpt-5.2-codex
  3. gc/gemini-3-pro-preview
```

**Usage:**

```
Codex CLI:
  export OPENAI_BASE_URL="http://localhost:20128"
  Model: quality-first
```

**Behavior:**

```
Request → cc/claude-opus-4-5
  ❌ Quota out → cx/gpt-5.2-codex
  ❌ Quota out → gc/gemini-3-pro-preview
  ❌ All out → Return error (no cheap fallback)
```

**Use case**: Critical production code, complex refactoring.

---

### Example 5: Multi-Subscription (Maximize All)

**Goal**: Use all subscriptions before paying extra.

```
Dashboard → Combos → Create New

Name: multi-sub
Models:
  1. gc/gemini-3-flash-preview (FREE 180K/month)
  2. cc/claude-opus-4-5-20251101 (Pro subscription)
  3. cx/gpt-5.2-codex (Plus subscription)
  4. gh/gpt-5 (Copilot subscription)
  5. glm/glm-4.7 (Cheap backup)
  6. if/kimi-k2-thinking (Free emergency)
```

**Monthly cost (200M tokens):**

```
50M via Gemini CLI: $0 (free tier)
80M via Claude Code: $0 (subscription)
40M via Codex: $0 (subscription)
20M via Copilot: $0 (subscription)
8M via GLM: $4.80
2M via iFlow: $0
Total: $4.80 + existing subscriptions
```

**Result**: Use 190M tokens from subscriptions, only $4.80 extra.

---

### Example 6: Quota Reset Optimization

**Goal**: Distribute usage based on reset times.

```
Dashboard → Combos → Create New

Name: reset-optimized
Models:
  1. cc/claude-opus-4-5 (5h reset, use morning)
  2. gc/gemini-3-flash (1K/day, use afternoon)
  3. glm/glm-4.7 (daily 10AM reset, use evening)
  4. minimax/MiniMax-M2.1 (5h rolling, use night)
  5. if/kimi-k2-thinking (unlimited, emergency)
```

**Daily routine:**

```
08:00 - 13:00: Claude Code (fresh 5h quota)
13:00 - 18:00: Gemini CLI (1K/day quota)
18:00 - 22:00: GLM (resets 10AM next day)
22:00 - 08:00: MiniMax (5h rolling) or iFlow
```

**Result**: Code 24/7 with minimal costs.

---

## Use Combos in CLI Tools

### Claude Desktop

Edit `~/.claude/config.json`:

```json
{
  "anthropic_api_base": "http://localhost:20128/v1",
  "anthropic_api_key": "your-tokenhop-api-key",
  "model": "budget-combo"
}
```

### Codex CLI

```bash
export OPENAI_BASE_URL="http://localhost:20128"
export OPENAI_API_KEY="your-tokenhop-api-key"

codex --model quality-first "your prompt"
```

### Cline / Continue / RooCode

```
Provider: OpenAI Compatible
Base URL: http://localhost:20128/v1
API Key: [from dashboard]
Model: free-combo
```

### API Request

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "premium-coding",
    "messages": [
      {"role": "user", "content": "Write a function to..."}
    ],
    "stream": true
  }'
```

---

## Best Practices

### 1. Always Include Free Tier

```
✅ Good:
cc/claude-opus → glm/glm-4.7 → if/kimi-k2-thinking

❌ Bad:
cc/claude-opus → glm/glm-4.7
(no free fallback, can run out of quota)
```

**Why**: Ensures 24/7 availability, never blocked by quota.

### 2. Order by Cost (Cheap to Expensive)

```
✅ Good:
glm/glm-4.7 → minimax/MiniMax-M2.1 → cc/claude-opus

❌ Bad:
cc/claude-opus → glm/glm-4.7
(wastes subscription quota on simple tasks)
```

**Exception**: If you want to maximize subscription value, put subscription first.

### 3. Match Quality Requirements

```
For production code:
cc/claude-opus → cx/gpt-5.2-codex → glm/glm-4.7

For quick tasks:
glm/glm-4.7 → if/kimi-k2-thinking

For experimentation:
if/kimi-k2-thinking → oc/muse-spark-1.3-contributor-free
```

### 4. Consider Quota Reset Times

```
Morning combo (fresh quotas):
cc/claude-opus → cx/gpt-5.2-codex

Evening combo (quotas likely exhausted):
glm/glm-4.7 → minimax/MiniMax-M2.1 → if/kimi-k2-thinking
```

### 5. Create Multiple Combos for Different Use Cases

```
premium-coding: For complex tasks
budget-combo: For simple tasks
free-combo: For experimentation
quality-first: For production code
```

**Switch between combos** based on task requirements.

### 6. Monitor Combo Performance

```
Dashboard → Analytics → Combo Usage:
  premium-coding:
    80% via cc/claude-opus (good, using subscription)
    15% via glm/glm-4.7 (acceptable backup)
    5% via minimax (rare fallback)
```

**Optimize**: If too much fallback usage, increase primary quota or reorder models.

---

## Advanced Configuration

### Set Budget Limits per Combo

```
Dashboard → Combos → Edit → Budget:
  Daily limit: $5
  Monthly limit: $50
```

When limit reached, tokenhop skips paid models and uses free tier only.

### Enable/Disable Models in Combo

```
Dashboard → Combos → Edit → Models:
  ✅ cc/claude-opus-4-5 (enabled)
  ❌ glm/glm-4.7 (temporarily disabled)
  ✅ if/kimi-k2-thinking (enabled)
```

**Use case**: Temporarily disable expensive models without deleting combo.

### Clone Existing Combo

```
Dashboard → Combos → Clone "premium-coding"
→ Creates copy with "-copy" suffix
→ Modify and save as new combo
```

**Use case**: Create variations for different scenarios.

### Second model delay

The fastest strategy tries one model at a time unless you set a delay. Open Dashboard, then Combos, then Edit, and choose Fastest. The field is Second model delay (ms). Leave it blank or set 0. That is the default.

Enter a whole number from 1 to 10000. tokenhop starts the first model immediately. If that model has not produced a valid response after the delay, tokenhop starts the second model. The client receives the first valid response, including the start of a stream. tokenhop cancels the other request. The cancelled request is not recorded as a latency sample. A delay can raise upstream cost and quota use.

A combo with fewer than two models never starts a second request. A conversation pinned to one model does not start a second model. A combo that is itself a member of another combo does not start a second model. If the first model fails before the delay ends, the second model starts immediately. If both fail, tokenhop continues with the next model in the list.

### Conversation Cache Affinity

Providers cache the start of a prompt (system prompt, tools, earlier turns) and bill cached tokens at a lower price. The cache lives with one model, so if a combo sends turn 2 of a chat to a different model than turn 1, the cache is lost.

With cache affinity, tokenhop remembers which combo model answered a conversation and sends that conversation's next turns to the same model.

- **Strategies**: Fallback, Round robin, Weighted and Fastest. Fusion asks every model on each turn, so the setting does not apply to it.
- **Default**: On for Round robin, Weighted and Fastest combos. Turn it off per combo in **Dashboard → Combos → Edit** with the **Keep each conversation on one model** switch, then save.
- **Fallback**: Off by default. A Fallback combo starts every turn on its first model, so without the setting a conversation goes to the second model only for the turn the first one fails, then comes back. Turn the switch on to keep the conversation on the model that answered its first turn instead, so a conversation never alternates between models of different vendors.
- **New conversations** are still spread by the strategy. Round robin and Weighted advance once per conversation, not once per request.
- **On failure** the conversation stays on its model. A later turn is tried only on the pinned model, and on any other model in the combo with the same model id through a different provider (for example `cx/gpt-5` and `openai/gpt-5`). If none of them answers, the request returns that error and the pin stays, so the client can retry. A conversation never moves to a different model mid-session: the next model would receive the first model's earlier turns, and some providers refuse such a transcript. Only the first turn of a conversation falls back through the whole combo, and the model that answers it gets the pin. To move a conversation off a model that keeps failing, start a new conversation, or turn off **Keep each conversation on one model** for that combo.
- **Refusals**: when a model refuses the request (for example Claude's `refusal` stop reason, which reaches clients as `content_filter`), that answer never takes the pin. A conversation without a pin moves on to the next model in the combo instead; the last model's refusal is returned if every model refuses. A pinned conversation gets its model's refusal back and keeps its pin.
- **Quota**: a Weighted pin stays even when the pinned model's live quota headroom reads 0. Setting its weight to 0 releases the pin.
- **Capability adapter**: when a request needs an input the pinned model cannot read (for example an image), a model from that input's capability adapter pool (**Dashboard → Combos → Capability adapter**) may still answer that one turn, including one that is already a model in the combo. Only adapter models made by the pinned model's vendor are used, because the adapter model receives the conversation's earlier turns. The vendor is the company that made the model, not the provider serving it: `openrouter/anthropic/claude-…` and `anthropic/claude-…` have the same vendor, `openrouter/openai/gpt-…` does not. tokenhop reads the vendor from the model id. If it cannot tell the vendor of either model (for example `qoder/auto`, a custom model with an unfamiliar name, or a fine-tune by another company), that adapter model is not used. A nested combo has no vendor either, so a conversation pinned to one gets no adapter model from the outer combo; the nested combo can still use one when it keeps its own pin. An adapter model never takes the pin. When no adapter model qualifies, the pinned model answers, other models in the combo do not answer for it, and the input is dropped as it would be for that model on its own. To keep image turns working in a pinned conversation, add a model from the same vendor to the adapter pool.
- **Fastest**: a pinned conversation does not start a second model, even when a second model delay is set.
- **Restarts**: combo pins are saved in the database and reloaded when tokenhop starts, so a restart or an upgrade does not move running conversations to another model. A pin's last-used time is saved at most every 5 minutes, so a pin can expire up to 5 minutes early after a restart. Account pins are not saved; they stay in memory.
- **Expiry**: a pin lasts 1 hour after the conversation's last request and is renewed on every turn. This applies to combo pins and account pins alike. Set `CACHE_AFFINITY_TTL_MS` to change this. A pin for a conversation recognised only by a prompt hash (the last step in the list below) also has a hard limit of 15 minutes from the first request, however busy it is, because unrelated chats can share a prompt. Set `CACHE_AFFINITY_PROMPT_PIN_MAX_AGE_MS` to change this. Pins for a client session id keep the 1 hour sliding lifetime only.
- **Limits**: tokenhop keeps up to 10,000 pins per store (combo pins and account pins each have their own limit) and drops the least recently used first. Set `CACHE_AFFINITY_MAX_PINS` to change this. Each workspace may hold up to 2,000 pins per store, so one busy workspace cannot push out another workspace's pins. Set `CACHE_AFFINITY_MAX_PINS_PER_WORKSPACE` to change this. Without workspaces, all pins count as one workspace.
- **Pins are saved when a model answers**: a pin is written only after a model or account served the request. A failed attempt, or the slower model of a Fastest second-model race, never leaves a pin. When a combo is a model inside another combo, the inner combo's pin is saved only if the outer combo serves its answer too. A Fusion panel model (or a combo used as one) keeps its pin only when the judge's answer, built from that panel answer, is served; a failed judge, an unused or failed panel answer, or an outer combo that skips the Fusion leaves no pin. If only one panel model answers, it is asked again directly and keeps its pin when that answer is served. Two requests that start the same new conversation at the same time go to the same model and the same account.
- **Saving settings** resets pins only where routing changed. Saving combo or account routing settings for a workspace clears the pins and rotation of that workspace only. Instance routing changes can clear them for every workspace; importing account-routing settings resets all account pins, and importing a configuration resets all combo pins. Changing only **Keep each conversation on one account** or **Keep each conversation on one model**, including in the combo editor, clears nothing. Editing a combo's name or models, or deleting it, clears that combo's rotation and pins.

How tokenhop recognises a conversation, in order:

1. A Claude Code session: the session in `metadata.user_id`, or the `x-claude-code-session-id` header.
2. An Antigravity session id in the request body.
3. A session header: `x-session-id`, `session-id`, `session_id` or `x-amp-thread-id`.
4. A body field: `prompt_cache_key`, `session_id` or `conversation_id`.
5. A hash of the leading system prompt and the first user message.

If a client sends a constant session id, or identical prompts with no session id, all of those requests share one pin.

Pins are kept in memory only and are separate for each workspace. A restart clears them.

---

## Troubleshooting

**Issue: Combo not appearing in model list**

**Solution:**

1. Refresh dashboard
2. Check combo is saved (green checkmark)
3. Restart CLI tool to refresh model list

**Issue: Combo always uses last model (free tier)**

**Solution:**

1. Check quota for primary models (Dashboard → Quota)
2. Verify API keys are valid (Dashboard → Providers)
3. Check budget limits not exceeded

**Issue: Combo costs more than expected**

**Solution:**

1. Dashboard → Analytics → Review combo usage
2. Check if primary models are quota-exhausted
3. Reorder models (put cheaper first)
4. Set budget limits

---

## Related

- [Smart Routing](./smart-routing.md) - How auto fallback works
- [Quota Tracking](./quota-tracking.md) - Monitor usage and costs
