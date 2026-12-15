# Moni Market Radar

Zero-dependency Obsidian plugin for embedding live prediction-market, perpetual funding, and DeFi yield radars directly inside Markdown research notes—desktop and mobile (`isDesktopOnly: false`).

## Features

### 1. Live `moni-radar` Markdown Code Blocks

Add a fenced `moni-radar` code block to any note to render a live, theme-adaptive table with **Refresh** and **Insert Snapshot as Markdown Table** buttons:

````markdown
```moni-radar
mode: whales
limit: 5
```
````

Supported `mode` values:

| `mode` | Live Feed | Endpoint |
|---|---|---|
| `whales` | Polymarket Whale Radar convergence signals | `https://sharp.monis.dpdns.org/api/signals` |
| `disputes` | UMA Optimistic Oracle disputes & challenge windows | `https://sharp.monis.dpdns.org/api/disputes` |
| `arb` | CrossArb Polymarket vs Kalshi net-of-fee spreads | `https://arb.monis.dpdns.org/api/spreads` |
| `funding` | 7-venue perpetual funding-rate spreads | `https://funding.monis.dpdns.org/api/opportunities` |
| `yield` | Pendle v2 PT × Morpho Blue leveraged loop yields | `https://yield.monis.dpdns.org/api/yields` |

Optional parameters inside `moni-radar` blocks:
- `limit: 5` — Number of rows to display (`1`–`50`, defaults to plugin setting).
- `minSpread: 1` — Minimum edge/spread/score threshold (net edge % for `arb`, net APR % for `funding`, 1x spread % for `yield`, challenge spread % for `disputes`, sharp score for `whales`).
- `title: My Watchlist` — Custom card header.

### 2. Command Palette Actions

- `Insert live Polymarket Whale Radar table`
- `Insert live UMA OracleWatch Disputes table`
- `Insert live CrossArb (Polymarket vs Kalshi) table`
- `Insert live 7-Venue Funding Arb table`
- `Insert live Pendle x Morpho Yield table`
- `Open Moni Market Radar sidebar`

### 3. Interactive Sidebar View

Click the ribbon activity icon or run **Open Moni Market Radar sidebar** to switch across all five live feeds and insert timestamped Markdown snapshots into your active research note with one click.

## Network Usage & Privacy Disclosure

- All five feeds query keyless, read-only public market data from `*.monis.dpdns.org` (`sharp.monis.dpdns.org`, `arb.monis.dpdns.org`, `funding.monis.dpdns.org`, `yield.monis.dpdns.org`) using Obsidian's built-in `requestUrl` API.
- No vault content, note text, analytics, or telemetry is ever uploaded.
- Optional Pro API keys configured in Settings are stored locally in your vault's plugin `data.json` and sent only as an `Authorization: Bearer <key>` header to their matching `*.monis.dpdns.org` feed.

## Manual Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest GitHub Release.
2. Place them in `<YourVault>/.obsidian/plugins/moni-market-radar/`.
3. Reload Obsidian and enable **Moni Market Radar** in **Settings → Community plugins**.

## License

MIT — see [LICENSE](LICENSE).
