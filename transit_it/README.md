# Transit IT Portal

A separate CIS-themed portal for OC Transpo scheduled trip and vehicle block distance/time. It uses the CIS Tools Portal's white, charcoal, red-accented interface and tool-card layout. The original Python app remains separate at the repository root.

The production build **always downloads the official live OC Transpo ZIP**. There is no production fixed-file or upload selector. Source ZIPs are read only; generated static snapshots retain the validated trip metrics and original stop-time values needed for drilldown.

## Local preview

From the repository root, with Python 3.9+:

```bash
python3 transit_it/build.py
python3 transit_it/preview.py --port 8770
```

Open **http://127.0.0.1:8770**. Fetch now downloads the official feed again and rebuilds a fresh snapshot in the background. The previous snapshot remains available until the new manifest is published. No Python or Node dependencies are needed for the build or Python preview. A current browser with `DecompressionStream` support is required for compressed data shards.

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

The build reads `../engine.py` and `../app.py` from the same repository checkout. The Pages `functions/api/refresh.js` file supplies the small owner-refresh endpoint. Git integration is required for the deploy-hook rebuild flow; a Direct Upload-only project will not provide that build pipeline.

### Connect daily and manual refresh

1. Under the new Pages project's **Settings → Build → Deploy hooks**, create a hook targeting `main`.
2. In the Pages project's **Variables and Secrets**, add the hook URL as secret **`CLOUDFLARE_DEPLOY_HOOK`**.
3. Generate an owner refresh key locally: `python3 -c 'import secrets; print(secrets.token_urlsafe(32))'`. Save it privately, then add it as secret **`PORTAL_REFRESH_KEY`** in the Pages project. Do not put it in source code or a browser URL.
4. In the GitHub repository's **Settings → Secrets and variables → Actions**, add the same hook URL as secret **`CLOUDFLARE_TRANSIT_IT_DEPLOY_HOOK`**.
5. Run **Actions → Refresh Transit IT feed → Run workflow** once. The workflow reports whether Cloudflare accepted the build request; confirm the resulting Pages deployment succeeds.
6. The deployed project enables `DAILY_REFRESH_ENABLED=yes` in `wrangler.jsonc`. The status endpoint reports it connected only when the owner key and deployment hook are also configured. Disable that flag when disconnecting the daily workflow.

The GitHub workflow `.github/workflows/refresh-transit-it.yml` schedules **`5 0 * * *`**, daily at **00:05 UTC**, and also supports manual runs. GitHub scheduled jobs can start late under load; 00:05 UTC is the requested trigger time, not a guarantee that a new feed is published at that exact minute. Cloudflare then fetches and processes the feed before publishing.

**Fetch now:** on the deployed portal, the owner enters the refresh key once per page session. The browser sends it in an Authorization header to the same-origin refresh endpoint. The Cloudflare deployment-hook secret stays on the server. Visitors can browse public GTFS analytics without an owner key. The endpoint rejects cross-origin requests and invalid keys, and reports configuration/upstream errors. A successful request means the rebuild was accepted, not that the feed has already finished processing.

A failed fetch/build leaves the previous Cloudflare deployment available. The portal checks for a newly published manifest after a refresh and reloads when one appears; a 15-minute timeout reports that the new snapshot has not appeared. Feed snapshots older than 36 hours show a warning. The UI does not claim the daily connection is active before it is configured.

## Free-tier design

GTFS processing happens in the Pages build environment, not inside a Workers request. Browsers load only summaries for services active on the chosen date, plus an individual stop-time shard when needed. Data are precompressed and partitioned; no hosted Python server, D1, R2, paid Worker, or paid database is required.

The first measured clean snapshot has **174 assets**, **59,693,703 bytes total**, and a **467,018-byte largest asset**, below Pages Free's 20,000-file / 25 MiB per-file limits. Once-daily rebuilds are roughly 31 builds/month, before source changes/manual refreshes, within the published 500-build monthly Free allowance. Quotas are shared with the account's other projects; this code does not upgrade or enable paid resources.

See [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [deploy hooks](https://developers.cloudflare.com/pages/configuration/deploy-hooks/), [build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/), and [GitHub schedule semantics](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Validation

```bash
node --test transit_it/tests/*.test.mjs
python3 -m unittest discover -s transit_it/tests -p 'test_*.py' -v
```

These checks cover service exceptions and 24+ times, whole-block filters, gaps/overlaps, missing/partial totals, unassigned trips, frequency exclusion, CSV escaping, refresh authentication and failures, source preservation, shard contents, and Cloudflare asset limits. `functions/api/refresh.js` also compiles with Wrangler's Pages Functions builder.

The browser implementation was compared with the original Python engine for **every block** on December 8 (857 blocks) and December 20 (389 blocks). All distance, running-time, span, gap, overlap, missing-count, and trip-count values matched. Trip 30109110's 34 stop-time inputs and 25.83071 km matched as well. Browser checks exercised the new home, analytics view, trip drilldown, and actual official-feed Fetch now flow.

All existing calculation limitations remain: meters are an explicit assumption; distance is last minus first cumulative distance; constant zero distances across distinct stops are unavailable; totals may be partial; no unreported deadhead is inferred. See the parent repository's `VERIFICATION.md` for feed facts and source archive metadata checks.

Generated site assets live in `transit_it/dist/` and are ignored by Git. Feed downloads and SQLite caches remain in the root `data/` directory, also ignored. Cloudflare production builds start from a clean checkout; local repeated builds can retain earlier snapshot directories for existing browser sessions.
