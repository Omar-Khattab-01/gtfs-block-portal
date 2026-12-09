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
| Project name | `route-block-distance` |
| Production branch | `main` |
| Framework preset | None |
| Root directory | `transit_it` |
| Build command | `python3 build.py` |
| Build output directory | `dist` |
| Python version variable | `PYTHON_VERSION=3.12` |

The build reads `../engine.py` and `../app.py` from the same repository checkout. The former public refresh endpoint returns HTTP 410 and cannot start a build. Git integration is required for the deploy-hook rebuild flow; a Direct Upload-only project will not provide that build pipeline.

### Automatic daily refresh

The deployed portal is **https://route-block-distance.pages.dev**. Its native Cloudflare scheduler is **https://transit-it-refresh.okhattabom.workers.dev** (read-only health response).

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

GTFS processing happens in the Pages build environment, not inside a Workers request. Browsers load only summaries for services active on the chosen date, plus an individual stop-time shard when needed. Schedule data are precompressed and partitioned; no hosted Python server or R2 is required. Live tracking uses a separate D1 Free database and two small Workers, without enabling a paid plan. The tiny scheduler uses one of the Free account’s five Cron Triggers and makes one scheduled build-hook request per day.

Snapshot tests enforce Pages Free's 20,000-file / 25 MiB per-file limits. Service summaries include compact stop progress arrays for the live comparison; individual shapes and full stop-time detail still load on demand. Once-daily rebuilds are roughly 31 builds/month, before source changes/manual refreshes, within the published 500-build monthly Free allowance. Quotas are shared with the account's other projects; this code does not upgrade or enable paid resources.

See [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [deploy hooks](https://developers.cloudflare.com/pages/configuration/deploy-hooks/), [build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/), [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), and [GitHub schedule semantics](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Validation

```bash
node --test transit_it/tests/*.test.mjs
python3 -m unittest discover -s transit_it/tests -p 'test_*.py' -v
# Node 22+ for real Workers/D1 runtime integration checks:
npm ci --prefix transit_it/realtime
npm test --prefix transit_it/realtime
```

The original calculation and portal suites cover service exceptions and 24+ times, whole-block filters, gaps/overlaps, missing/partial totals, unassigned trips, frequency exclusion, CSV escaping, text-typed Excel identifiers, map segment distances, invalid map coordinates, retired public refresh endpoint, daily scheduler behavior, source preservation, shard contents, and Cloudflare asset limits. `functions/api/refresh.js` also compiles with Wrangler's Pages Functions builder.

The browser implementation was compared with the original Python engine for **every block** on December 8 (857 blocks) and December 20 (389 blocks). All distance, running-time, span, gap, overlap, missing-count, and trip-count values matched. Trip 30109110's 34 stop-time inputs and 25.83071 km matched as well. The simplified interface opens directly to the block tables, with route/date filters, trip drilldown, and Excel exports. Feed-management panels and quality badges are omitted.

All existing calculation limitations remain: meters are an explicit assumption; distance is last minus first cumulative distance; constant zero distances across distinct stops are unavailable; totals may be partial; no unreported deadhead is inferred. See the parent repository's `VERIFICATION.md` for feed facts and source archive metadata checks.

Generated site assets live in `transit_it/dist/` and are ignored by Git. Feed downloads and SQLite caches remain in the root `data/` directory, also ignored. Cloudflare production builds start from a clean checkout; local repeated builds can retain earlier snapshot directories for existing browser sessions.

## Live GTFS-RT comparison

**Live comparison** polls the same-origin read-only `/api/live?date=YYYY-MM-DD` endpoint every minute. Filter by service date, route, block/trip, observation state, or identifier. Block filters retain all trips in matching blocks. Open a trip or block for the scheduled trace, stop distances, and collected comparison; current vehicle positions use blue map markers. Live Excel exports preserve text identifiers and omit feed hashes.

The private `route-block-live-collector` Worker fetches OC Transpo VehiclePositions and TripUpdates using its encrypted `PROD_API_KEY` secret. It has no public route. The public `route-block-live` Worker invokes it through a service binding on Cron `* * * * *`, stores compact date/bucket history in `route-block-live-history` D1, and exposes only public transit observations. The Pages proxy is configured with `LIVE_WORKER_URL`; the subscription key is never sent to the browser or repository. The existing 00:05 UTC static refresh is separate.

Joins require an active scheduled trip, explicit GTFS-RT service date, compatible start time and route, and the same static-feed SHA-256. Frequency templates, undated observations, mismatched feed versions, and unresolved instances are not silently assigned. The SHA is internal provenance and never included in Excel exports. New source versions retain separate history rather than merging incompatible runs.

The source checked on December 8, 2026 provided coordinates but no usable odometer or current-stop-sequence fields. Therefore **observed GPS estimate** sums straight lines between consecutive reports on the same trip/vehicle, with at most 180 seconds between reports. Movements below 15 meters are treated as jitter; jumps above 60 m/s are excluded. The first sighting alone has no distance. Vehicle swaps and long reporting gaps break the chain. These estimates omit unobserved periods and can undercount bends or miss detours; they are not certified actual mileage or proof of trip completion. **Observed time** sums only intervals with usable GPS pairs, not trip runtime. Stop-sequence and odometer normalization are supported if the publisher supplies them later, but the current UI remains explicitly GPS-based.

**Route progress estimate** projects a fresh position onto the scheduled shape, calibrated to cumulative stop distances. Positions beyond 150 meters from the shape and ambiguous repeated alignments remain unavailable. **Schedule by now** interpolates scheduled cumulative stop distances on the service clock, including 24+ hours. Predicted delay/cancellation comes from TripUpdates and remains separate from measured progress. No observation means unknown. Positions older than two minutes are not shown as live, and source errors/staleness are displayed. No history exists before collection started (December 8, 2026, about 20:17 America/Toronto).

Trip history retains seven service dates. Capture and merge work is split across Workers Free invocations. Sixteen bucket rows per service date keep trip history writes bounded (roughly 23,040 state writes/day at continuous full updates, plus vehicle state, metadata and locks); quotas are shared with the account and should be checked as usage grows. See the vehicle visibility section below for combined collection usage. Individual history rows are bounded below D1's 2 MB row limit. The implementation never upgrades the account automatically.

### Deployment and local live preview

The administrator-only **Deploy live comparison collector** GitHub workflow creates/reuses the dedicated D1 database, applies `realtime/schema.sql`, and deploys the private collector and public reader/scheduler. It uses encrypted repository secret `CLOUDFLARE_LIVE_DEPLOY_TOKEN`, scoped to Workers Scripts Edit, D1 Edit, and Account Settings Read in the intended account. The approved temporary deployment token expires December 15, 2026. Expiry affects future deployments, not the running collector. Replace it through the owner's credential workflow when needed. The OC Transpo key is configured separately as the collector's encrypted `PROD_API_KEY` Worker secret; Wrangler preserves it on deployments.

```bash
# Build the latest official static feed, then read public live observations locally:
python3 transit_it/build.py
LIVE_WORKER_URL=https://route-block-live.okhattabom.workers.dev python3 transit_it/preview.py --port 8770
```

The normal preview without this environment variable shows an honest disconnected state. Runtime tests use synthetic protobuf feeds with the official GTFS-RT bindings and actual local Workers/D1 simulation. Pure tests cover field presence, GPS continuity and discontinuities, odometers, date/feed/instance joins, 24+ clocks, ambiguous map projection, forecasts, and the read-only Pages proxy. No source GTFS ZIP is changed.

## Vehicle feed visibility

The **Vehicle activity** tab records presence by stable GTFS-RT vehicle ID, independently of trip, block, schedule version, or service-date assignment. Reported vehicle labels are displayed when supplied, with feed IDs retained separately. Records with no vehicle ID cannot be tracked. Counts are distinct reported vehicles, not verified fleet utilization or a count of vehicles outside a garage.

Every successful, fresh full VehiclePositions snapshot updates one of sixteen `rt_vehicles` bucket documents. A missing vehicle becomes **Not in latest feed** and retains its last observed location, last snapshot containing it, and first snapshot missing it. The displayed timer measures time since the last snapshot containing it. A reappearance clears the presence flag. The separate outing inference described below applies a 15-minute healthy-feed absence threshold. Trips, routes, blocks and midnight changes do not split vehicle identity. The last seven Ottawa calendar dates on which each ID appeared support distinct daily counts and a date filter; the default shows all tracked vehicles, including those last seen yesterday.

Presence in a feed is separate from position freshness. A vehicle can be **In latest feed** with an old GPS measurement. Blue map markers require a fresh position; grey markers show historical last reported locations. Failed/stale source feeds, failed browser requests and incompletely merged snapshots show **Status unknown**, never a manufactured fleet-wide disappearance. A missing vehicle may suggest a garage return, but the portal neither confirms a depot return nor closes an outing from feed disappearance.

The read-only `/api/vehicles` Pages endpoint proxies the existing collector API. Vehicle tracking starts with this feature's deployment; previous trip aggregates do not reconstruct vehicle visibility history. Stable vehicle records remain across midnight, retain at most seven observed-date labels, and expire after seven calendar dates without a sighting. A missing schedule manifest pauses trip joins while feed capture and vehicle visibility continue.

Scheduled collection is split between two minute handlers and private half-bucket processors, with sixteen vehicle bucket writes per source snapshot. Combined trip and vehicle state writes are bounded around 46,080/day before metadata/locks and account-shared usage, within the dedicated design's D1 Free write allowance. Credentials and source GTFS archives are unchanged.

Vehicle tests cover absent/unassigned trips, deduplicated IDs, repeated snapshots, disappearance and reappearance, stale GPS, failed/regressing feeds, incomplete merges, overnight identity, calendar-day counts, retention, safe identifier keys, read-only access, and actual Workers/D1 persistence.


## Hybrid mileage and inferred outings

Vehicle activity offers Activity periods, Accumulated by vehicle, and Feed visibility. Today defaults to the current Ottawa calendar date and rolls over at local midnight. Custom date range includes both selected dates; All retained dates combines available history. Fleet kilometres, vehicle-hours, counts, table totals and exports use the same selected period. Aggregate time is shown in vehicle-hours, not calendar days: ten buses observed for one hour total ten vehicle-hours. Overnight activity stays on one row while its metrics are allocated to the reporting dates. View methods and the separately labelled full vehicle history retain their whole-period scope. Distinct counts deduplicate vehicle IDs across activity periods. Reporting windows do not extend the existing seven-date retention or collect new data.

`hybrid_assets.py` derives 4,096 small trip indexes and shared, calibrated route profiles from the existing generated snapshot. It uses ordered stop coordinates, the original route geometry, and validated `stop_times.shape_dist_traveled`, subtracting the nonzero first distance. Missing/nonmonotonic anchors, unavailable coordinates and incompatible geometry are rejected. No source ZIP is changed. Versioned profiles are immutable; the collector validates service dates/calendar exceptions, route and trip start metadata. An early actual departure is allowed; the scheduled clock never credits kilometres.

For a new vehicle measurement, the collector projects GPS onto the appropriate calibrated shape. Matching uses forward continuity and rejects positions more than 100 m from the shape or with ambiguous branches separated by over 300 m of route progress. Accepted route increments are not whole-trip completions. A valid pair without usable route continuity uses GPS straight-line distance, labelled fallback and unclassified. No interval is counted twice. Duplicate/regressing measurement times, gaps over 180 seconds, known feed outages and implausible jumps over 60 m/s are not joined. Movements below 15 m are filtered as jitter; small route regressions up to 30 m are clamped. These are operational estimates, not odometer-certified measurements.

Estimated revenue-service time includes accepted progress and interior dwell on a matched passenger trip. Waiting within 20 m of a route endpoint is kept separate unless forward movement is observed. Other observed time stays unclassified; it is not automatically deadhead or paid working time. Unmeasured time is the observed outing span minus accepted measurement intervals; distance across those intervals remains unknown, not zero. Initial collection is marked partial and no earlier vehicle mileage is reconstructed. GPS measurement age and feed publication age remain separate.

An outing closes at the last sighting after 900 seconds of continuous healthy-feed absence. Short absences retain the same outing. Publisher/collector gaps or known failed captures reset the healthy-absence accumulation, mark continuity uncertain, and prevent a distance bridge. A reappearance after a qualifying absence starts a new outing. Boundaries are inferred feed sessions, not confirmed garage movements. Stored epoch timestamps preserve real elapsed duration over midnight and daylight-saving changes. Midnight-crossing intervals are divided between Ottawa dates in proportion to elapsed time, including distance (an estimated allocation).

Active outing state stays in the existing sixteen `rt_vehicles` buckets. Closed records move atomically into `rt_outings` once, so minute-by-minute writes do not grow with historical outing count. Closed history expires after seven Ottawa dates by end date; an ongoing outing can span dates. Public read-only `/api/vehicles?date=YYYY-MM-DD` or `/api/vehicles?start=YYYY-MM-DD&end=YYYY-MM-DD` returns current state plus overlapping archived activity periods. Range dates are inclusive Ottawa dates; reversed or incomplete ranges are rejected. Client aggregation uses stored per-date measurements and elapsed time split at Ottawa midnight, including 23/25-hour daylight-saving days. The API uses stable cursor pages of 500 archived rows; the browser follows every page before displaying or exporting a report. All matching rows are shown without a display-page limit. Bus search matches the prefix of the displayed bus number only. Opening a bus loads all retained outings across dates, with expandable trip visits and last matched progress. Progress is position along a trip, not a certification that all preceding travel was observed or that the trip completed.

Each active outing retains at most 96 recent GPS samples for display, compacted further on closure; this does not change accumulated metrics. Gap detail is bounded to 24 entries and trip/method detail to 128 groups, with visible truncation notes. Exported kilometres are estimates; missing values remain blank, time fields ending `_s` use seconds, identifiers are typed XLSX text cells, and no feed fingerprint is included. Full scheduled distance of identified trips is a separate reference in the drilldown.

Two scheduled handlers coordinate two capture calls, four trip partitions and sixteen vehicle partitions. Each vehicle partition uses two private half-bucket processors and commits both atomically, with at most two coordinators running concurrently. Each vehicle partition has a bounded static-asset lookup budget and an in-memory cache; unavailable assets fall back to the labelled GPS method. The state-write budget remains roughly 46,080 rows/day before metadata, locks, archive inserts, retention/index writes and account-shared usage. The additional D1 table/index is additive, and no paid resources or broader credentials are enabled.

### Captured route geometry and trip visits

Each accepted route interval stores its exact static-feed/profile identity and observed start/end kilometre positions. Blue map lines clip that calibrated GTFS geometry to those bounds; orange lines join accepted consecutive GPS fallback measurements. Gaps and unobserved trip remainders are never connected. Shared profiles are stored once in D1 `rt_profiles` and expire after eight days without use, covering the seven-date outing retention. Per-trip visits preserve observed timing, progress, route/GPS/revenue totals and captured sections across midnight and changes of trip assignment. Older records retain their original aggregates; missing detailed progress is labelled. A legacy trace can be reconstructed only from one unambiguous trip and the exact matching static-feed fingerprint. No full trip or missing geometry is invented.

### Free-tier CPU and failure isolation

See [the collector review](docs/free-tier-collector.md) for current limits, account usage, private processing layout, request/write budgets and reproducible synthetic CPU tests. Failed partitions cannot prevent later partitions from running. Public page reads do not launch collection. The daily 00:05 UTC static build remains unchanged.
