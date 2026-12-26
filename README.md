# Pi Roam plugins

[Codex Meter](plugins/codex-meter/README.md) shows Codex usage and lets Pi owners set speed defaults per login and model. See [tests and diagnostics](plugins/codex-meter/test/README.md) and the [changelog](plugins/codex-meter/CHANGELOG.md).

<img src="plugins/codex-meter/screenshots/accounts.png" width="450" alt="Codex Meter showing Personal and Work usage, reset times and per-model speed settings">

*Synthetic accounts and usage. One bolt means Fast; two mean Ultra Fast.*

With Pi Roam running, install from Git:

```sh
pi-roam plugin install git:github.com/jbly-dev/pi-roam-plugins
```

Already following this repository? Keep the same source and run `pi-roam plugin update git:github.com/jbly-dev/pi-roam-plugins`. The root `package.json` lists the plugin for discovery.

For a local checkout **instead**, run from the repository root:

```sh
cd plugins/codex-meter
npm install --ignore-scripts
pi-roam plugin install .
```

Run `npm run check`, `npm test` and `npm pack` in `plugins/codex-meter/`.
