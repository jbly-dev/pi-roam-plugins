# Testing Codex Meter

From the repository root with Node 26.15.1 and Pi Roam 1.12.0, run `cd plugins/codex-meter` and `npm install --ignore-scripts`. Run all commands below in that plugin folder.

## Offline checks

- `npm run check` — TypeScript, Biome and plugin validation.
- `npm test` — synthetic credentials and responses only. Pi servers and workers run the actual `npm pack` tarball beside a test transport (requires npm and tar). CLI tests run the real entry point under Node permissions without network access, with an in-memory login and simulated clock and sockets.
- `PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/path/to/chromium npm test` — include desktop and phone layouts in Chromium. Set `PI_ROAM_SHOTS` to choose a screenshot directory.

### README screenshots

Use the Chromium test above with `PI_ROAM_SHOTS` set to a temporary directory, never a live session. For the README crops, temporarily use a 375 × 640 viewport in `integration.test.ts`. Capture `codex-closed` in dark mode (click outside the composer first) and `codex-meter-speed` in light mode (click the Personal heading to clear focus). For 2× PNGs, use `Page.captureScreenshot` with `clip: { x: 0, y: 640 - height, width: 375, height, scale: 2 }`. Use heights 174 for `composer.png` and 268 for `accounts.png`. Check the crops before replacing the files in `screenshots/`.

## Opt-in diagnostics

`npm run probe -- --live` — read-only comparison using an unexpired local Pi CLI Codex login in `~/.pi/agent/auth.json`, not Roam's credential store. From a source checkout, append e.g. `gpt-6.2-sol:normal gpt-6.2-sol:ultrafast` to **spend quota** on one small completion per distinct eligible pair (maximum 16). This also checks [consumer task accounting](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/backend-client/src/client/task_usage.rs) for those fresh IDs only. Missing or mismatched speed groups exit nonzero after at most three post-turn reads (successive waits of 15, 60 and 120 seconds). A match indicates accounting class, not physical speed. No credential refresh, settings changes or writes.

Check the offers and remaining allowance before authorizing any completions. The CLI runs standalone: Pi 1.12 offers an HTTP fetch override but no WebSocket factory. Only this process wraps the WebSocket constructor during a call, checking the actual headers and frame, denying a second connection or send and restoring the constructor on scope exit (including errors). Importing the module does not run the probe.

### Streaming check

**Spend subscription quota:** pick **one** command, not both. The second includes the first control.

```sh
npm run probe -- --live --measure
# OR: reproduce the December 26 run, including conditional extension and a delayed read
npm run probe -- --live --measure --extend --recheck=6
```

- Default: four calls, `gpt-6.2-sol` Normal / Ultra Fast / Ultra Fast / Normal. `--extend` authorizes up to 12 **additional** calls: the same pattern with Fast on `gpt-6.3-astra`, `gpt-6.2-astra` and `gpt-6-luna`. No substitute model or tier. The Sol screen below must pass or all four Sol roots must have the expected differentiated accounting classes immediately. No extension based on a late result. Stop on invalid samples, failed checks or conflicting accounting. Not an exhaustive test of combinations.
- Per call: one new WebSocket, 30 s timeout, serialized `max_output_tokens=512` including reasoning, target about 200 visible tokens. Maximum 2,048 output tokens for the control or 8,192 with extension, **plus input**. Quota multipliers differ. The diagnostic requires a recognized consumer plan, no reported block, live Codex reset times and >10% left in each reported Codex window. Usage and offers are checked before each batch; this doesn't reserve quota. No retries, HTTP fallback, tools, login refresh or settings changes.
- Accounting preflight uses only fresh isolated roots. After each batch, query all completed roots. Optional `--recheck=N` (1–360 whole minutes) waits once **in this process** on missing/partial accounting, then reads only those roots again. No inference during recheck. Keep the process open; quitting loses the IDs. No disk manifest, ID input or history scan. Revalidate account and subject before and after each query; an expired or changed login stops the check. **Rerunning spends quota again.**
- Exit nonzero on errors, invalid samples, missing or mismatched accounting, even if timings were valid. A match requires complete, uniquely matched rows and one available Codex group per root with exact model, low effort and expected speed (`standard`, `fast`, `ultrafast`), a reported usage source and no known pre-root watermark. The [consumer contract](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/backend-client/src/client/task_usage.rs) permits missing dimensions; we don't count them as confirmation. No `data_as_of` means unknown freshness. [Recent activity can be delayed](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/tui/src/analytics/task_panel.rs#L377-L388); none of these delays is a settlement guarantee.

## Reading the results

Each arm uses `Meter.request` with temporary in-memory defaults, the trusted Pi Codex `streamSimple` adapter, the same fixed-width text and low effort. Fresh session/cache keys, thread header and correlation metadata are diagnostic additions, not a native thread or a change to the plugin. The client checks its own serialized `response.create` before sending (Normal omits the tier, Fast sends `priority`, Ultra Fast sends `ultrafast`). Raw response fields are observed before Pi normalization. Neither `default` nor local pricing tells us which subscription tier was served.

Times in ms: `setup` is adapter start to send, including connection; `first` and `done` are from send to first nonempty text delta and raw completion. `span` is first-to-last text, not total time. `approxTextPerS` divides reported output minus reasoning by that span; it includes first-chunk tokens and may include framing. Prefer equal-work durations. Reject malformed or incomplete streams, wrong text/model, missing token counts, implausible lengths or coarse delivery (fewer than ten nonempty chunks, fewer than three gaps ≥1 ms, one chunk over a quarter of the text or a gap at least half the span). `lower`/`upper` span the callbacks around bytes 40 and 360; they describe sampling granularity, **not** uncertainty bounds on actual generation. Network buffering and service pacing can compress or stretch arrival times.

When available, `engineGeneration` is `sampling_and_stream_total_ms` for a single response-scoped engine call matched by response ID, `engineTTFT` is engine total minus that interval, and `engineOutputPerS` uses all reported output tokens. These aren't necessarily user-visible times. The spending screen requires both requested runs to beat both Normal runs on text span, middle callback brackets and approximate text rate, with matched input/cache counts. If engine data appears, require four valid matches and separation there too. `pairedSpanRatios` are Normal / requested in each pair. This conservative screen limits spend, not a statistical test. Reversing order reduces simple drift but can't remove time-varying load, warm-up, transport effects or workload bias.

## Why only Sol Ultra Fast? · December 26, 2026

The old probe showed **filtered** offers, and the old router required a known price. Both could hide valid pairs. Now only the exact Pi model and an eligible `service_tiers[].id` in the login's catalog enable Fast (`priority`) or Ultra Fast (`ultrafast`). Prices are labels. Legacy `additional_speed_tiers` mirrored these as `fast`/`ultrafast`; neither aliases nor reasoning levels grant access. See the [official request filter](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/openai_models.rs#L1249-L1276).

One existing Pi CLI Pro login returned a weekly window with reset. The raw catalog **did not offer Astra 6.3 Ultra Fast**. [Stable Codex 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) and the 0.181.0 prerelease version query returned identical IDs, visibility, plans and tiers (13 rows, all included the login's plan). Omitting `client_version` returned HTTP 400.

| Raw model IDs | Raw tiers | Plugin result |
| --- | --- | --- |
| `gpt-6.2-sol` | priority, ultrafast | Both |
| `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-luna` | priority | Fast, including 5.6 Luna without a price |
| `gpt-5.6-sol`, `gpt-5.6-terra` | priority | Hidden by Codex |
| `gpt-reserve`, `codex-auto-review` | priority | Hidden and absent from Pi |

[OpenAI's rate card](https://help.openai.com/en/articles/12642688) lists Fast, not Ultrafast, for 6.3 Astra. [Plan and workspace rules](https://learn.chatgpt.com/docs/agent-configuration/speed) limit Pro $200 to 6.2 Sol; Pro $500 and eligible Enterprise/Edu can have additional models, subject to permissions and residency. A generic Pro label doesn't establish eligibility. The plugin only requests Astra 6.3 Ultra Fast when advertised. A separate one-off native Pi stream sent it directly, got `default` and did not verify delivery.

## Raw responses and native accounting

Three live Pi Codex WebSocket calls checked the serialized `response.create` frame and raw completion. Sol 6.2 Normal (no tier), Sol 6.2 `ultrafast` and Astra 6.3 `priority` returned the requested models but **all reported `default`**. Events showed `auto` then `default`; no tier/speed metadata confirmed acceleration. The earlier five SSE calls also returned `default`, including Sol Ultra Fast with the [official routing hint](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/client.rs#L1716-L1732). Roam's request hook edits the body only. The plugin doesn't spoof client identity or change global headers. [API response semantics](https://developers.openai.com/api/reference/resources/responses/methods/create) aren't a subscription guarantee.

A separate Codex CLI 0.180.0 ChatGPT login selected Normal and Ultra Fast on two fresh Sol 6.2 threads. Both turns completed, but the app-server didn't report a served tier. Consumer task accounting returned `unavailable` with no groups for both through 197 seconds. That's neither zero usage nor proof of fallback. Without a signal distinguishing the two requests, we didn't expand the native test to other models.

## Streaming comparison

On December 26, 2026, text arrived faster in **both orders** on one Pi CLI Pro login. Each row is two matched pairs: Normal then the indicated request, then the reverse. Times are first-to-last text, excluding setup and time to first text. The last column is separate [server engine timing](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/codex-api/src/engine_timing.rs#L26-L101), not end-to-end time.

| Model | Request | Normal ms | Requested ms | Engine generation ms, Normal → requested |
| --- | --- | ---: | ---: | --- |
| `gpt-6.2-sol` | Ultra Fast | 3984, 3877 | 742, 341 | 1852, 2044 → 381, 374 |
| `gpt-6.3-astra` | Fast | 3713, 3713 | 2376, 2604 | 2111, 2072 → 1160, 1331 |
| `gpt-6.2-astra` | Fast | 3712, 3648 | 2602, 2594 | 1199, 1115 → 947, 938 |
| `gpt-6-luna` | Fast | 3560, 3565 | 2368, 2363 | 1004, 1053 → 1038, 938 |

Every request returned the exact model and identical text: 220 input tokens, none cached, 203 output tokens, none reported as reasoning. All raw tiers went from `auto` to `default`. Consumer task accounting for all 16 isolated roots still returned `unavailable`, no groups and no freshness timestamp six minutes after the last batch. Luna's engine results were mixed. First text wasn't consistently earlier. Two pairs on a short copying task cannot establish typical agent performance, a guaranteed gain, the served tier or billing. Pi CLI, native Codex and Roam logins may differ.
