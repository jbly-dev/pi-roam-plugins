# Codex Meter

The ring beside the model shows the lowest remaining Codex allowance on the session login (or first eligible login). Click for all accounts and reset times. Usage refreshes every two minutes while visible, catching up on return. A stale reading is marked, never treated as fresh.

## Install and use

Tested with Pi Roam 1.12.0 and Node 26.15.1. Run `npm install --ignore-scripts` here, then **Plugins → Add plugin** → this folder → Apply. No extra runtime dependencies. Open a Coding session with **Configure** access. You need **Manage** on a built-in OpenAI Codex login; the agent needs **Use**. No API keys or custom endpoints.

**Only a Pi owner can change speeds.** Open **Normal** or **Speeds** beside a login. Click a model’s icon to choose Normal (gauge), Fast (one bolt) or Ultra Fast (two bolts). Returning one model to **Normal** clears only its default. This doesn't switch models or change reasoning.

- **Pi-wide, until reset:** Subsequent matching generation requests across workspaces, existing and future sessions, agents and subagents use that default, even with no page open or after a restart. Anyone using that provider can consume more allowance. Other providers, apps, compaction and already-tiered requests are untouched.
- **Request only:** [Short streams delivered text faster in a controlled test](#streaming-comparison), but the served tier is unconfirmed. × means base included usage, not speed. `?×` means unknown cost. Credits, overages and promotions can differ; check [pricing](https://learn.chatgpt.com/docs/pricing#speed-multipliers).
- **Storage:** The Pi server stores only provider ID, a fingerprint of account and OAuth subject, model and tier. A different identity on the same provider doesn't inherit defaults. The original identity's choices resume if it returns. Normal deletes the corresponding row. No tokens or usage history are stored by the plugin.
- **Checks:** Workers use Pi's OAuth authorization for [usage](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs) and [models](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/endpoint/models.rs) only at `https://chatgpt.com/backend-api`, without redirects. These private endpoints can change. Matching requests recheck identity, grants, Pi model and live defaults, refreshing account data on first use and after two minutes. Failed checks, stale data, blocked usage or a withdrawn tier leave the request untouched. An [account spending or workspace limit](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/chatwidget/rate_limits.rs#L392-L414) can pause speeds even if a rolling window shows allowance left. Saved defaults resume when eligible. Rate limits respect Retry-After.

## Why only Sol Ultra Fast? · December 26, 2026

The old probe showed **filtered** offers, and the old router required a known price. Both could hide valid pairs. Now only the exact Pi model and an eligible `service_tiers[].id` in the login's catalog enable Fast (`priority`) or Ultra Fast (`ultrafast`). Prices are labels. Legacy `additional_speed_tiers` mirrored these as `fast`/`ultrafast`; neither aliases nor reasoning levels grant access. See the [official request filter](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/openai_models.rs#L1249-L1276).

One existing Pi CLI Pro login returned a weekly window with reset. The raw catalog **did not offer Astra 6.3 Ultra Fast**. [Stable Codex 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) and the 0.181.0 prerelease version query returned identical IDs, visibility, plans and tiers (13 rows, all included the login's plan). Omitting `client_version` returned HTTP 400.

| Raw model IDs | Raw tiers | Plugin result |
| --- | --- | --- |
| `gpt-6.2-sol` | priority, ultrafast | Both |
| `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-luna` | priority | Fast, including 5.6 Luna without a price |
| `gpt-5.6-sol`, `gpt-5.6-terra` | priority | Hidden by Codex |
| `gpt-reserve`, `codex-auto-review` | priority | Hidden and absent from Pi |

[OpenAI's rate card](https://help.openai.com/en/articles/12642688) lists Fast, not Ultrafast, for 6.3 Astra. [Plan and workspace rules](https://learn.chatgpt.com/docs/agent-configuration/speed) limit Pro $200 to 6.2 Sol; Pro $500 and eligible Enterprise/Edu can have additional models, subject to permissions and residency. A generic Pro label doesn't establish eligibility. Astra 6.3 Ultra Fast was **not forced**; an isolated test verifies it routes if advertised.

## Verification

Three live Pi Codex WebSocket calls checked the serialized `response.create` frame and raw completion. Sol 6.2 Normal (no tier), Sol 6.2 `ultrafast` and Astra 6.3 `priority` returned the requested models but **all reported `default`**. Events showed `auto` then `default`; no tier/speed metadata confirmed acceleration. The earlier five SSE calls also returned `default`, including Sol Ultra Fast with the [official routing hint](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/client.rs#L1716-L1732). Roam's request hook edits the body only. The plugin doesn't spoof client identity or change global headers. [API response semantics](https://developers.openai.com/api/reference/resources/responses/methods/create) aren't a subscription guarantee.

A separate Codex CLI 0.180.0 ChatGPT login selected Normal and Ultra Fast on two fresh Sol 6.2 threads. Both turns completed, but the app-server didn't report a served tier. Consumer task accounting returned `unavailable` with no groups for both through 197 seconds. That's neither zero usage nor proof of fallback. Without a signal distinguishing the two requests, we didn't expand the native test to other models.

- `npm run check` — TypeScript, Biome and plugin validation.
- `npm test` — offline unit tests and disposable Pi servers/workers. Set `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN` for Chromium.
- `npm run probe -- --live` — read-only comparison using an unexpired local Pi CLI Codex login in `~/.pi/agent/auth.json`, not Roam's credential store. From a source checkout, append e.g. `gpt-6.2-sol:normal gpt-6.2-sol:ultrafast` to **spend quota** on one small completion per distinct eligible pair (maximum 16). This also checks [consumer task accounting](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/backend-client/src/client/task_usage.rs) for those fresh IDs only. Missing or mismatched speed groups exit nonzero after at most three post-turn reads (successive waits of 15, 60 and 120 seconds). A match indicates accounting class, not physical speed. No credential refresh, settings changes or writes.

### Streaming comparison

On December 26, 2026, text arrived faster in **both orders** on one Pi CLI Pro login. Each row is two matched pairs: Normal then the indicated request, then the reverse. Times are first-to-last text, excluding setup and time to first text. The last column is separate [server engine timing](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/codex-api/src/engine_timing.rs#L26-L101), not end-to-end time.

| Model | Request | Normal ms | Requested ms | Engine generation ms, Normal → requested |
| --- | --- | ---: | ---: | --- |
| `gpt-6.2-sol` | Ultra Fast | 3984, 3877 | 742, 341 | 1852, 2044 → 381, 374 |
| `gpt-6.3-astra` | Fast | 3713, 3713 | 2376, 2604 | 2111, 2072 → 1160, 1331 |
| `gpt-6.2-astra` | Fast | 3712, 3648 | 2602, 2594 | 1199, 1115 → 947, 938 |
| `gpt-6-luna` | Fast | 3560, 3565 | 2368, 2363 | 1004, 1053 → 1038, 938 |

Every request returned the exact model and identical text: 220 input tokens, none cached, 203 output tokens, none reported as reasoning. All raw tiers went from `auto` to `default`. Consumer task accounting for all 16 isolated roots still returned `unavailable`, no groups and no freshness timestamp six minutes after the last batch. Luna's engine results were mixed. First text wasn't consistently earlier. Two pairs on a short copying task cannot establish typical agent performance, a guaranteed gain, the served tier or billing. Pi CLI, native Codex and Roam logins may differ. See [reproduction, quota and limitations](test/README.md).
