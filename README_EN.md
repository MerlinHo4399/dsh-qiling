# DSH Qiling 🐋

**A DeepSeek Harness companion that lives on your desktop.**

[中文](README.md) · [Changelog](CHANGELOG.md) · [Iteration notes](ITERATION-NOTES.md)

DSH Qiling (器灵) is started by the DSH plugin and exits with DSH. Its transparent,
always-on-top native window lets you follow the Agent's state while you work in an
editor, a browser, or any other application.

> **Version 0.1.0.** This repository is a renamed fork of
> [QCYTSN/dsh-dafeiyu](https://github.com/QCYTSN/dsh-dafeiyu) 0.1.23 with local
> additions (usage ledger, per-turn cost, balance alerts, self-check, usage
> history, custom copy, edge snapping, in-page companion, performance mode,
> install preflight). It is **not published to npm**; install from a local `.tgz`.

## What it does

- Mirrors real DSH task state: thinking, searching, editing, running, verifying,
  waiting for confirmation, success and error.
- Shows project, step, multi-task and todo progress when DSH provides it.
- Shows the DeepSeek balance, today's spend (an explicit ledger of
  consume / recharge / adjustment entries you can correct by hand), and the cost
  of the last turn with DeepSeek peak/off-peak pricing.
- Alerts on low balance or over-budget days; ships a self-check panel, usage
  history, per-status custom copy, edge snapping with left-edge flip, an optional
  in-page companion, and a performance mode (24 fps / 12 fps / static).
- Drag, head pat, poke and tail interactions, plus size, bubble, sound and
  reduced-motion settings.

## Install

The package is distributed as a local `.tgz`; quit DSH completely first, then
install into the matching profile:

```powershell
# Pack from a source checkout
pnpm install --frozen-lockfile
pnpm pack --pack-destination "$HOME\.dsh\plugin-packages"

# Official desktop app: use the CLI bundled with the app
& "<DSH install dir>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$HOME\.dsh\plugin-packages\dsh-qiling-0.1.0.tgz"
```

Or run the checked installer, which refuses to start while DSH or the helper is
still running:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1
```

## Development

```powershell
pnpm install --frozen-lockfile
npm test                      # 206 JavaScript tests
npm run test:python           # 60 Python tests
npm run build:helper          # rebuild the native helper after changing runtime/*.py
```

See the Chinese [README](README.md) for the full feature list, settings table and
troubleshooting notes, and [docs/UPDATING.md](docs/UPDATING.md) for upgrades,
rollback and migration from `dsh-dafeiyu`.

## Assets and licences

The animation frames come from [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)
(MIT), converted to 24 fps transparent WebP. The source code and the character
assets carry separate notices: read [ASSET_LICENSE.md](ASSET_LICENSE.md),
[assets/dsh-pet-LICENSE.txt](assets/dsh-pet-LICENSE.txt) and [LICENSE](LICENSE).
Older frames are archived under `legacy/` and are not shipped in the package.
