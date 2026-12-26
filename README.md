# Codex Meter

One Pi Roam plugin (`jbly.codexmeter`) for ChatGPT subscription usage and optional speed requests on **OpenAI Codex** logins. No model switch, reasoning change, API key, or separate sign-in. Normal leaves requests untouched.

**Speed is a request, not a guarantee.** The signed-in catalog offered Fast and Ultra Fast, but all five live completions (including one routing diagnostic) reported `service_tier: default`. Faster execution was **not verified**. The speed menu warns before selection. Assume increased allowance or credit use is possible even if the returned tier is inconclusive.

## Install and use

Tested with Pi Roam 1.12.0 (v1), Node 26.15.1. Use a matching Pi Roam; the plugin uses its shipped providers, harness, sessions and transcript contracts. No runtime npm dependencies of its own.

1. Keep this repository in its own folder. For a folder source, run `npm ci --ignore-scripts` there. As Pi owner, **Plugins → Add plugin** and select that folder, or `pi-roam plugin install /absolute/path/to/this/repository`. Review pending changes and Apply if prompted. No need to edit login files or `models.json`.
2. Look for the small ring next to the model in a **Coding session** composer. It shows the lowest remaining Codex percentage for the session login (or the first available login if none matches). You need Configure on this session's agent, Manage on each login and the session agent needs Use on it. If nothing appears, check those grants and **Settings → Model provider → OpenAI Codex**. API keys, compatible endpoints and customized provider configurations aren't supported.
3. Click the percentage to see all available accounts, remaining allowance and reset countdowns. Hover over a limit for usage and local reset time, or over the login name for its Pi thing ID suffix. Two logins for the same subscription can show the same allowance. There is no total across accounts. Only reported limits appear; some plans show just a weekly limit. Extra pools are tucked under **Other limits**.
4. Open **Normal** by a login, select a target model and request **Fast** or **Ultra Fast**. Only choices offered for the login and model appear. Use the actual model picker in the composer to run that model on that login. This menu doesn't switch it. The session model label is not a subagent override. **Normal** clears that login's selection.
5. One selection per login applies to subsequent matching generation requests by **all agents in this session**, including subagents and later steps of a running turn. It lasts up to 30 minutes or until the session worker exits or plugin reloads; closing the popover doesn't cancel it. Others able to send work in this session can consume that allowance. “Last routed” means the hook supplied a tier, **not** that OpenAI honored it. No change to other models, compaction, cache warming, defaults or other sessions.

The composer checks usage automatically on mount and every two minutes while the page is visible. Hidden tabs pause and check when overdue on return. Refreshes coalesce per login, with a 15-second cooldown and backoff for 429 (`Retry-After`, otherwise 60 seconds). After five minutes a snapshot is stale for new choices; wait for the next update. A transient failure may leave a marked last good reading, not valid speed offers. Missing authorization, access denial or a changed login discards old readings on refresh. A failed refresh or withdrawn offer clears the speed request. If a selected request can't be safely matched, the plugin makes no edit. It never retries with a cheaper tier or another model.

## Eligibility and usage cost

Checked online **2026-12-26**. The table shows documented **included usage** multipliers relative to Standard, not throughput, and separately the catalog of one signed-in test login. OpenAI calls Ultra Fast **Ultrafast**; it's not the Ultra reasoning setting. The CLI's `fast` maps to wire `priority`. The plugin only considers the pairs below, intersected with both Pi's model list and explicit `service_tiers[].id` in the account's live catalog. No guess from a model name, pricing alone, or a CLI alias. A catalog entry is not proof of effective routing.

| Model | Fast `priority` | `ultrafast` | Test login advertised |
| --- | ---: | ---: | --- |
| `gpt-6.3-astra` | 2× | — | Fast |
| `gpt-6.2-astra` | 2× | 6× | Fast |
| `gpt-6.2-sol` | 2× | 6× | Both |
| `gpt-6.1-sol` | 2.5× | 8× | Fast |
| `gpt-6.1-terra` | 2.5× | — | Fast |
| `gpt-6-astra` | 2.5× | 8× | Fast |
| `gpt-6-sol` | 2.5× | — | Fast |
| `gpt-6-luna` | 2.5× | — | Fast |

The speed guide highlights 6.3 Astra and 6.2 Sol for Fast in Codex; the pricing table and account catalog also list older Fast pairs. For Ultrafast, the guide lists Pro $200 for 6.2 Sol in Codex, Pro $500 and eligible Enterprise/Edu for the broader set. Workspace permissions, region, spend controls and model access apply. No Ultrafast for Plus/Business per the pricing table. Fast has a Business standard-rate promotion through Dec 31, 2026. Purchased credit and eligible enterprise overage rates can differ: Fast generally 2×; Ultrafast generally 6×, with eligible 6.2 overages 3× through Feb 28, 2027 Pacific. Check current pricing before use. API-key service has separate token pricing and limits; API availability does not grant subscription eligibility.

## Verification

Live checks used **one existing Pi CLI Codex OAuth login**, not a Roam private store. The usage and model catalog GETs returned HTTP 200; one 604800-second usage window with a reset was parsed. Two OpenAI Codex providers were listed in the Roam session, but their separate credentials were not extracted or assumed identical. Multi-account isolation is covered with fixtures. The live installation and session defaults were not changed.

Four short real calls via Pi's Codex `streamSimple` SSE path, low effort, no retries. The probe checked the outgoing body after serialization and inspected raw `response.completed` rather than trusting HTTP status, local price calculation, or timing:

| Requested model | Sent `service_tier` | HTTP | Completed model | Returned `service_tier` |
| --- | --- | --- | --- | --- |
| `gpt-6.2-sol` | `priority` | 200 | `gpt-6.2-sol` | `default` |
| `gpt-6.2-sol` | `ultrafast` | 200 | `gpt-6.2-sol` | `default` |
| `gpt-6.3-astra` | `priority` | 200 | `gpt-6.3-astra` | `default` |
| `gpt-6.2-astra` | `priority` | 200 | `gpt-6.2-astra` | `default` |

The first three exercised the shared payload router; the fourth also ran the final refresh/choice/identity checks around it. Earlier local probe setup checks stopped before POST (transcript normalization and zstd body handling). Other pairs are catalog/documentation only.

### Does the Codex routing hint change the result?

The official client builds `x-codex-routing-hint: model=<model>;tier=<tier>` for ordinary tiered Codex backend requests. It uses it for [HTTP streaming](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/core/src/client.rs#L2432-L2441) **and** [WebSocket connection setup](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/core/src/client.rs#L2673-L2678), including prewarm. It is not a WebSocket-only feature or proof of service.

One additional isolated SSE call on the same eligible login sent `gpt-6.2-sol` with `service_tier: ultrafast` **and** the matching `x-codex-routing-hint: model=gpt-6.2-sol;tier=ultrafast`. The probe checked both on the outgoing request and kept Pi's client identity. HTTP 200, completed model `gpt-6.2-sol`, final `service_tier: default` again. The only event response tiers observed were `auto` and `default`. No HTTP or event response headers or response metadata keys matching `tier`, `speed` or `priority` indicated otherwise. The diagnostic exited nonzero as designed. No additional models, Fast-with-hint or live WebSocket calls were tried for this comparison.

OpenAI's [Responses reference](https://developers.openai.com/api/reference/resources/responses/methods/create) describes the returned `service_tier` as the processing mode actually used; the [Fast mode guide](https://developers.openai.com/api/docs/guides/priority-processing) describes `default` on downgrade. These are public **API** semantics, not an assurance about the private subscription endpoint. I found no documented subscription-specific override or alternative confirmation in the [Codex stream handling](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/codex-api/src/sse/responses.rs). The results are consistent with standard service; neither the cause nor any acceleration is established. Timing and local cost accounting are not evidence of tier.

Roam 1.12's `GenerationTask.beforeProviderRequest` can replace the request body only. `afterResponse` sees a normalized message, not raw SSE. Standalone Pi provider calls accept headers, but session-wide stream headers would also affect unrelated turns, providers and models. There is no demonstrated benefit from the hint here, and the plugin does not override headers, transport, provider configuration or access controls.

### Reproduce

```sh
npm ci --ignore-scripts
npm run check      # TypeScript, Biome, pi-roam plugin check
npm test           # fixtures and isolated Pi server/worker, no live subscription required
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/path/to/chromium npm test
```

The integration test stages the unchanged plugin outside its development `node_modules` and starts a disposable Pi server and session worker. It creates a synthetic built-in Codex login, checks owner/viewer access and uses `Dashboard.refresh` and `choose` before real `AgentConversation.submit` turns. The test-only worker fixture forces SSE and intercepts fetch **without network** for usage, catalog and generation. It decodes the final POST and echoes its model and tier through the assistant transcript. Assertions verify `gpt-6.2-sol` with `priority`, `ultrafast`, then **no tier field** after Normal. Durable's hook receives the provider thing ID; the completed message names `openai-codex`. This test caught a race where notifying a released dashboard could abort hook registration. It proves agent routing to the transport, not remote fulfillment. No production transport is patched.

The browser test opens an isolated Pi Coding session with synthetic accounts, exercises the actual composer controls and writes PNGs under `PI_ROAM_SHOTS` (default `/tmp/pi-roam-shots/`). These are isolated test sessions, not live personal data.

**Opt in separately.** `test/live.ts` reads only the `openai-codex` entry of the local Pi CLI `~/.pi/agent/auth.json` for use, requiring a current OAuth access token and matching account. It does not refresh, write or print credentials. This is a separate test adapter, not used by the installed plugin. A Roam-only login won't suffice for this script. The first command only checks usage and offers. Each distinct pair you add explicitly requests one real, quota-consuming answer if eligible. It exits nonzero on missing, mismatched or unconfirmed tiers, including the observed `default`.

```sh
npm run probe -- --live
npm run probe -- --live gpt-6.2-sol:priority gpt-6.2-sol:ultrafast
# Separate diagnostic only; one additional real call, not the plugin's default behavior:
npm run probe -- --live --routing-hint gpt-6.2-sol:ultrafast
```

### Boundaries and references

The server intersects live permissions. The session worker uses Pi's held `ModelProvider.authorize({})` for the built-in Codex provider, with credential management left to Pi. It sends its read requests only to `https://chatgpt.com/backend-api/wham/usage` and `/backend-api/codex/models?client_version=0.180.0` on that host, refusing redirects. These are Codex client endpoints, **not stable public API contracts**. No raw replies, credentials or identity claims are sent to the page or logged. A worker-local fingerprint ties cached data and routing to a login. The `GenerationTask.beforeProviderRequest` hook rechecks the login, model, provider ID, API and standard base URL; it never replaces an existing service tier. Only the `service_tier` field is added. No extra agent tools, persistent state or ambient API-key lookup.

- OpenAI: [Fast and Ultrafast](https://learn.chatgpt.com/docs/agent-configuration/speed), [speed multipliers](https://learn.chatgpt.com/docs/pricing#speed-multipliers), [models and effort](https://learn.chatgpt.com/docs/models), [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference), [Ultrafast in the API](https://developers.openai.com/api/docs/guides/ultrafast-mode).
- Official Codex client: [usage route](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs), [catalog](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/endpoint/models.rs), [request construction](https://github.com/openai/codex/blob/main/codex-rs/core/src/client.rs).
- Pi Roam in-app docs: `pi:pi-roam`, `pi:writing-plugins`, `pi:harness`, `pi:recipes`, `pi.providers`. The [community index](https://github.com/jbly-dev/scavenged-roam-plugins) was consulted for category context only. Original implementation; no third-party plugin code, assets or runtime plugin dependencies from the index. MIT; see LICENSE.
