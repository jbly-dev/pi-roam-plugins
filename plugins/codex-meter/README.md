# Codex Meter

The ring beside the model shows the lowest remaining Codex allowance on the session login (or the first eligible login). Click for all accounts and reset times. Usage refreshes every two minutes while the page is visible and catches up on return. Failed or stale readings are marked.

<img src="https://raw.githubusercontent.com/jbly-dev/pi-roam-plugins/main/plugins/codex-meter/screenshots/composer.png" width="450" alt="Usage ring showing 32% left beside GPT-6.2 Sol in the dark composer">

*Synthetic usage: 32% left for the week, 63% for the five-hour window. The ring shows the lower value.*

## Install

Tested with Pi Roam 1.12.0 and Node 26.15.1. With Pi running, choose **one** source:

- **Git:** `pi-roam plugin install git:github.com/jbly-dev/pi-roam-plugins`. Use the repository URL, not a subfolder. Pi discovers `plugins/codex-meter/` through the root `chord.plugins` list.
- **Local checkout:** From the repository root, run `cd plugins/codex-meter`, `npm install --ignore-scripts`, then `pi-roam plugin install .`. Alternatively, after installing dependencies, enter the plugin folder’s absolute path in **Plugins → Add plugin → Look up → Install**. Use **Apply** after local edits.

**Updating from the old layout:** If following the Git repository’s default branch or a branch containing the move, run `pi-roam plugin update git:github.com/jbly-dev/pi-roam-plugins` or use **Check for updates** and update Codex Meter. No reinstall or data migration is needed: `jbly.codexmeter` and its saved defaults are unchanged. Pins to old commits or tags stay there. If your local folder source already points to the repository root, keep it, install dependencies in `plugins/codex-meter/` and **Apply**. Don’t add a second copy.

Open a Coding session with **Configure** access. You need **Manage** on a built-in OpenAI Codex login and the agent needs **Use**. Use ChatGPT OAuth without custom provider configuration, not API keys or custom endpoints.

## Speed requests

**Only a Pi owner can edit speeds.** Open **Normal** or **Speeds** beside a login. Click a model’s icon to choose Normal (gauge), Fast (one bolt) or Ultra Fast (two bolts). Normal clears only that login’s default for that model. The plugin never changes the model or reasoning level.

<img src="https://raw.githubusercontent.com/jbly-dev/pi-roam-plugins/main/plugins/codex-meter/screenshots/accounts.png" width="450" alt="Personal and Work usage with two bolts for Sol and one for Astra under Personal">

*In this synthetic example, Personal requests Ultra Fast for Sol and Fast for Astra. Work stays on Normal.*

- **Pi-wide until reset.** Matching generation requests across workspaces, sessions, agents and subagents use the saved default, even with no page open or after a restart. Anyone using that provider can consume more allowance. Other providers, apps, compaction and already-tiered requests are untouched.
- **Availability depends on the login.** Both Pi and the login’s [Codex catalog](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/endpoint/models.rs) must offer the exact model. Fast requires `priority` and Ultra Fast requires `ultrafast` in its eligible service tiers. Prices do not determine eligibility.
- **A request, not a guarantee.** × indicates base included usage, not speed. `?×` means unknown cost. Credits, overages and promotions can differ; check [pricing](https://learn.chatgpt.com/docs/pricing#speed-multipliers). Short tests showed faster text delivery, but raw responses still reported `default` and accounting was unavailable. Neither the served tier nor billing was confirmed.

## Privacy and pauses

The Pi server saves only provider ID, a fingerprint of account and OAuth subject, model and tier. A replacement login does not inherit defaults; the original identity’s choices resume if it returns. The plugin does not persist tokens or usage history.

Workers use Pi’s OAuth authorization for [usage](https://github.com/openai/codex/blob/main/codex-rs/backend-client/src/client/rate_limit_resets.rs) and catalog reads only at `https://chatgpt.com/backend-api`, without redirects. These private endpoints can change. Matching requests recheck identity, grants, Pi model and live defaults, refreshing account data on first use and after two minutes, subject to rate-limit backoff. Failed checks, stale data, a withdrawn tier or an [account spending or workspace limit](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/chatwidget/rate_limits.rs#L392-L414) leave the request untouched. Saved defaults resume when eligible.

In a source checkout, `plugins/codex-meter/test/README.md` documents offline checks, opt-in diagnostics and the historical measurements.
