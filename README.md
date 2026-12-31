# ResNode Radar

[![CI](https://github.com/majiayu000/resnode-radar/actions/workflows/ci.yml/badge.svg)](https://github.com/majiayu000/resnode-radar/actions/workflows/ci.yml)
[![Monitor VPS Sources](https://github.com/majiayu000/resnode-radar/actions/workflows/monitor.yml/badge.svg)](https://github.com/majiayu000/resnode-radar/actions/workflows/monitor.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

VPS stock monitor and owner-run review site for Chinese cross-border operators.

[Browse the live inventory](https://majiayu000.github.io/resnode-radar/) ·
[Quick start](#quick-start) · [Monitoring contract](docs/monitoring-spec.md)

ResNode Radar tracks provider-backed VPS availability, records parser evidence,
and renders a static frontend for quick comparison. It is intentionally
data-first: no fallback mock products are shown when live provider parsing fails.

## What It Does

- Fetches provider pages from configured sources.
- Parses stock or order-entry evidence.
- Writes normalized monitor data to `data/products.json`.
- Validates generated data before publishing it.
- Serves a static frontend from `index.html`.

## What It Is Not

- Not affiliated with any listed VPS provider.
- Not a guarantee of stock, price, routing quality, or purchase success.
- Not a payment or provisioning system.
- Not a replacement for reading provider terms before ordering.

## Quick Start

The site is ready to preview from a fresh checkout. With Python 3, run this
from the repository root:

```sh
python3 -m http.server 4173 --bind 127.0.0.1
```

Open `http://127.0.0.1:4173/`. This serves the committed assets and
`data/products.json`; no Node installation, provider requests, or snapshot
regeneration are needed. Stop the server with Ctrl+C.

## Public Site

GitHub Pages serves the repository root from `main` at
<https://majiayu000.github.io/resnode-radar/>. The homepage uses that project
path for its canonical URL and sharing preview. `sitemap.xml` lists the homepage;
the unfinished review templates use `noindex` until real test evidence is added.
The committed preview is a screenshot of the public inventory interface, not
a promise of current stock or prices.

GitHub Pages crawler rules are read at the host root
(`https://majiayu000.github.io/robots.txt`), outside this project's deployment
path. A project-local `robots.txt` would not control crawling of this site.

## Release Policy

ResNode Radar is published as a source repository and static site project, not
as an npm package. `package.json` stays `private: true` intentionally.

## Local Preview

Follow [Quick Start](#quick-start) to view the checked-in snapshot. To collect
new observations instead, see [Update Data](#update-data).

## Data Contract

Provider sources live in `monitor/sources.json`. Generated monitor output lives in `data/products.json`.

`npm run monitor` validates each candidate before replacing `data/products.json`. If validation fails, the command exits unsuccessfully and keeps the previous snapshot. Readers see the previous complete file or the new complete file.

The standalone `npm run monitor:validate` command checks that the snapshot contains at least one record for each configured source, including a blocked or error record when collection fails. Several products from the same source count once.

The public frontend reads `data/products.json`; it does not contain fallback mock products. If a provider blocks scraping or parsing fails, the generated record must show `blocked` or `error`.

When collection is blocked or fails, new records keep the monitored address in
`sourceUrl` and leave `orderUrl` null: no checkout was verified. Consumers of
older snapshots should check `status` before offering a purchase action.

Each generated product record should carry enough evidence for a human reader to
distinguish:

- precise positive stock count
- order entry exists but count is unstated
- provider page blocked the parser
- parser failed or produced invalid data

## Update Data

To collect fresh observations, use Node.js 24 or newer (`.nvmrc` is provided)
and install the dependencies. This contacts the configured sources and replaces
`data/products.json` if the resulting snapshot passes validation. Blocked and
error records are valid observations.

```sh
npm ci
npm run monitor
npm run monitor:validate
```

## Monitoring

When the monitor workflow is enabled, its cron requests a run every 30
minutes. The schedule does not guarantee an update: runs can be delayed and
a disabled workflow does not run on a schedule. Check the [monitor run
history](https://github.com/majiayu000/resnode-radar/actions/workflows/monitor.yml)
and the snapshot generation time. Between 2026-10-28 and 2026-11-24, runs
were 3.3 to 11.8 hours apart. The homepage uses `generatedAt`
from the published `data/products.json` and marks the snapshot stale at 18 hours
of age, so a normally delayed run does not trigger the warning. Reloading the
page only reads the published snapshot.

Current adapters cover VIRCS, LisaHost, ZoroCloud, CstoneCloud, 学长网络, YINNET, PoloCloud, ZLIDC, and AaITR. For official sources, `available` means the parser found positive stock or an order path. AaITR Reader rows can instead report an explicitly positive stock heading from a third-party snapshot. Those rows link to the matching provider catalog for verification; the heading does not prove a checkout link or a precise count.

## License

MIT. See [LICENSE](LICENSE).
