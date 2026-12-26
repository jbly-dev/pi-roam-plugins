# Codex Meter

The ring beside the model shows the lowest remaining Codex allowance on the session login (or the first eligible login). Click for all accounts and reset times. Usage refreshes every two minutes while the page is visible and catches up on return. Failed or stale readings are marked.

## Install

Tested with Pi Roam 1.12.0 and Node 26.15.1. Run `npm install --ignore-scripts` in the plugin folder, then **Plugins → Add plugin** → this folder → **Apply**. No extra runtime dependencies.

Open a Coding session with **Configure** access. You need **Manage** on a built-in OpenAI Codex login and the agent needs **Use**. Use ChatGPT OAuth without custom provider configuration, not API keys or custom endpoints.

## Speed requests

**Only a Pi owner can edit speeds.** Open **Normal** or **Speeds** beside a login. Click a model’s icon to choose Normal (gauge), Fast (one bolt) or Ultra Fast (two bolts). Normal clears only that login’s default for that model. The plugin never changes the model or reasoning level.

- **Pi-wide until reset.** Matching generation requests across workspaces, sessions, agents and subagents use the saved default, even with no page open or after a restart. Anyone using that provider can consume more allowance. Other providers, apps, compaction and already-tiered requests are untouched.
- **Availability depends on the login.** Both Pi and the login’s [Codex catalog](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/endpoint/models.rs) must offer the exact model. Fast requires `priority` and Ultra Fast requires `ultrafast` in its eligible service tiers. Prices do not determine eligibility.
- **A request, not a guarantee.** × indicates base included usage, not speed. `?×` means unknown cost. Credits, overages and promotions can differ; check [pricing](https://learn.chatgpt.com/docs/pricing#speed-multipliers). Short tests showed faster text delivery, but raw responses still reported `default` and accounting was unavailable. Neither the served tier nor billing was confirmed.

## Privacy and pauses

The Pi server saves only provider ID, a fingerprint of account and OAuth subject, model and tier. A replacement login does not inherit defaults; the original identity’s choices resume if it returns. The plugin does not persist tokens or usage history.

Workers use Pi’s OAuth authorization for [usage](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs) and catalog reads only at `https://chatgpt.com/backend-api`, without redirects. These private endpoints can change. Matching requests recheck identity, grants, Pi model and live defaults, refreshing account data on first use and after two minutes, subject to rate-limit backoff. Failed checks, stale data, a withdrawn tier or an [account spending or workspace limit](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/chatwidget/rate_limits.rs#L392-L414) leave the request untouched. Saved defaults resume when eligible.

The source checkout’s test folder documents offline checks, opt-in diagnostics and the historical measurements.
