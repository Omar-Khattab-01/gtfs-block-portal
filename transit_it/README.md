# Route & Block Distance

A separate CIS-themed portal for OC Transpo scheduled trip and vehicle block distance/time. It uses the CIS Tools Portal's white, charcoal, red-accented interface. The original Python app remains separate at the repository root.

The production build **always downloads the official live OC Transpo ZIP**. There is no production fixed-file or upload selector. Source ZIPs are read only; generated static snapshots retain the validated trip metrics and original stop-time values needed for drilldown.

## Local preview

From the repository root, with Python 3.9+:

```bash
python3 transit_it/build.py
python3 transit_it/preview.py --port 8770
```

Open **http://127.0.0.1:8770**. Run the build command again to download and rebuild a fresh snapshot. The previous snapshot remains available until the new manifest is published. No Python or Node dependencies are needed for the build or Python preview. A current browser with `DecompressionStream` support is required for compressed data shards.

## Cloudflare Pages setup

Use the newly chosen Cloudflare account. The configuration intentionally contains no old account ID, login email, credentials, or database binding.

Create a **Pages project with Git integration**, connected to `Omar-Khattab-01/gtfs-block-portal`:

| Setting | Value |
|---|---|
| Project name | `transit-it-portal`, or the new name selected by the owner |
| Production branch | `main` |
| Framework preset | None |
| Root directory | `transit_it` |
| Build command | `python3 build.py` |
| Build output directory | `dist` |
| Python version variable | `PYTHON_VERSION=3.12` |

The build reads `../engine.py` and `../app.py` from the same repository checkout. The former public refresh endpoint returns HTTP 410 and cannot start a build. Git integration is required for the deploy-hook rebuild flow; a Direct Upload-only project will not provide that build pipeline.

### Automatic daily refresh

The deployed portal is **https://transit-it-portal.pages.dev**. Its native Cloudflare scheduler is **https://transit-it-refresh.okhattabom.workers.dev** (read-only health response).

The scheduler's production Cron Trigger is **`5 0 * * *`**, daily at **00:05 UTC**, verified through the Cloudflare API after its secret was installed. It only requests a Pages build; the build downloads and processes the official feed. Cloudflare documents up to 15 minutes for new Cron Trigger changes to propagate. Publishing follows the processing time, rather than occurring at exactly 00:05.

For a fresh installation:

1. Under the new Pages project's **Settings → Build → Deploy hooks**, create a hook targeting `main`.
2. Authenticate Wrangler to the intended account, then deploy the prepared scheduler: `npx wrangler deploy --config transit_it/scheduler/wrangler.jsonc`.
3. Add its encrypted hook using `npx wrangler secret put CLOUDFLARE_DEPLOY_HOOK --config transit_it/scheduler/wrangler.jsonc`, supplying the hook URL on stdin. The scheduler's configuration installs the 00:05 UTC Cron Trigger. The scheduler calls the hook directly, independently of the public site.
4. Optionally configure **`CLOUDFLARE_TRANSIT_IT_DEPLOY_HOOK`** as a GitHub Actions repository secret. **Actions → Rebuild distance portal → Run workflow** is an administrator-only backup, and reports whether Cloudflare accepted the build request.

The GitHub workflow is intentionally **manual only** so it cannot duplicate the daily Cloudflare trigger. The native schedule continues when the repository is quiet; GitHub scheduled workflows can be disabled after 60 days without repository activity. The temporary credential used to deploy the scheduler is not required at runtime; its expiration does not stop the schedule.

The public site has no refresh controls. Retrieval time and calendar coverage remain visible. A failed scheduled fetch/build leaves the previous Cloudflare deployment available. The retired `/api/refresh` endpoint returns HTTP 410 for all requests, even with former owner credentials; Pages owner-key secrets are no longer used by the portal.

## Maps and Excel exports

Block details show all active trips on one map, with a trip selector and color legend. Trip details show numbered stops, coordinate/time popups, and distances from the previous stop. Stop-table links zoom to their map markers. Segment labels appear at zoom 14 and above when **Stop distances** is enabled. Solid traces use the trip's GTFS shape; when a usable shape is missing, dashed links show the known stop sequence without claiming a road alignment. Missing coordinates leave gaps in these fallback links. Distances always come from the validated cumulative schedule values, never map geometry; unavailable distances remain unavailable.

`build.py` reads `stops.txt` and `shapes.txt` directly from the same original ZIP, exports one stop index and 64 compressed shape shards, and keeps the original ZIP unchanged. Map data and trip details load on demand. Leaflet 1.9.4 is vendored with its BSD license; interactive tiles use [OpenStreetMap](https://www.openstreetmap.org/copyright) with visible attribution and normal browser caching. No tile prefetch, offline download, paid Maps API, or API key is used. See the [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/).

The **Export Excel** button produces `.xlsx` with string cells for block, trip, route, and service IDs. IDs such as `03-01`, `12-05`, and `000123` stay text when opened in Excel, rather than being parsed as dates or numbers. Numeric distances and times remain numeric; unknown values stay blank. `feed_sha256` is omitted from exports. Hover or focus the elapsed-span and gaps labels for definitions; a visible time legend also explains these measures and the `_s` seconds fields. All strings, including formula-like identifiers, are stored as text without formulas. The exporter uses vendored SheetJS CE 0.20.3 with its Apache 2.0 license. The original standalone Python app's CSV export is separate.

## Free-tier design

GTFS processing happens in the Pages build environment, not inside a Workers request. Browsers load only summaries for services active on the chosen date, plus an individual stop-time shard when needed. Data are precompressed and partitioned; no hosted Python server, D1, R2, paid Worker, or paid database is required. The tiny scheduler uses one of the Free account’s five Cron Triggers and makes one scheduled build-hook request per day.

The map-enabled clean snapshot has **248 assets**, **67,095,252 bytes total**, and a **1,008,308-byte largest asset**, below Pages Free's 20,000-file / 25 MiB per-file limits. Once-daily rebuilds are roughly 31 builds/month, before source changes/manual refreshes, within the published 500-build monthly Free allowance. Quotas are shared with the account's other projects; this code does not upgrade or enable paid resources.

See [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [deploy hooks](https://developers.cloudflare.com/pages/configuration/deploy-hooks/), [build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/), [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), and [GitHub schedule semantics](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Validation

```bash
node --test transit_it/tests/*.test.mjs
python3 -m unittest discover -s transit_it/tests -p 'test_*.py' -v
```

The 37-test combined suite covers service exceptions and 24+ times, whole-block filters, gaps/overlaps, missing/partial totals, unassigned trips, frequency exclusion, CSV escaping, text-typed Excel identifiers, map segment distances, invalid map coordinates, retired public refresh endpoint, daily scheduler behavior, source preservation, shard contents, and Cloudflare asset limits. `functions/api/refresh.js` also compiles with Wrangler's Pages Functions builder.

The browser implementation was compared with the original Python engine for **every block** on December 8 (857 blocks) and December 20 (389 blocks). All distance, running-time, span, gap, overlap, missing-count, and trip-count values matched. Trip 30109110's 34 stop-time inputs and 25.83071 km matched as well. The simplified interface opens directly to the block tables, with route/date filters, trip drilldown, and Excel exports. Feed-management panels and quality badges are omitted.

All existing calculation limitations remain: meters are an explicit assumption; distance is last minus first cumulative distance; constant zero distances across distinct stops are unavailable; totals may be partial; no unreported deadhead is inferred. See the parent repository's `VERIFICATION.md` for feed facts and source archive metadata checks.

Generated site assets live in `transit_it/dist/` and are ignored by Git. Feed downloads and SQLite caches remain in the root `data/` directory, also ignored. Cloudflare production builds start from a clean checkout; local repeated builds can retain earlier snapshot directories for existing browser sessions.
