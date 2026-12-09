# Route & Block Distance

**Route & Block Distance** matches the CIS Tools Portal's white/charcoal/red theme and is hosted as a separate Cloudflare Pages Free project at [Route & Block Distance](https://route-block-distance.pages.dev). It always fetches OC Transpo's official live GTFS during builds, uses a native Cloudflare Cron Trigger for daily refresh at 00:05 UTC. The site shows retrieval time and calendar coverage alongside the distance and duration tables. Visitors cannot request feed refreshes.

Block and trip details include OpenStreetMap views with stop markers and schedule distances. Excel exports preserve block and trip IDs as text. The **Live comparison** section connects to OC Transpo GTFS-RT every minute, with vehicle locations, observed GPS distance estimates, route progress, and block/trip comparisons. Observation history starts at connection time and retains seven service dates; unavailable observations never imply cancellation or completion.

See **[Deployment and preview instructions](transit_it/README.md)**. Local preview: `python3 transit_it/build.py`, then `python3 transit_it/preview.py` at **http://127.0.0.1:8770**.

## Original standalone Python portal

A local, dependency-free portal for **scheduled distance and duration**, connected from `stop_times.trip_id` to `trips.trip_id` to `trips.block_id`. Includes the current OC Transpo static-feed downloader and uploads for other GTFS ZIPs.

## Run locally

Requires Python **3.9 or newer** and a modern browser. No pip or npm install is needed.

```bash
git clone https://github.com/Omar-Khattab-01/gtfs-block-portal.git
cd gtfs-block-portal
python3 app.py --fetch
```

Open **http://127.0.0.1:8765**. The first import of a large OC Transpo feed takes roughly a minute and creates an approximately 1.2 GB SQLite cache. Allow a few GB of free disk space. Subsequent starts reuse that cache:

```bash
python3 app.py
```

Alternatively, start without a feed and use **Fetch current feed** or **Upload GTFS**. Import a local ZIP explicitly:

```bash
python3 app.py --feed /absolute/path/to/feed.zip --units meters
# Other supported unit choices: kilometers, unknown
# Optional alternate local port:
python3 app.py --port 8766
```

The app binds only to `127.0.0.1`. Stop with Ctrl+C. This repository contains the application source; **GitHub Pages cannot execute the Python backend**. Public hosting is a separate deployment task.

## Explore

- Pick a **service date**, then a route, identifier/destination search, or data-quality filter.
- **Vehicle blocks:** distance, running time, elapsed span, gaps, overlaps, route combinations, and trip count. Route/search filters select *whole blocks* including their other routes.
- Open a block to see its timeline and ordered trip sequence; open a trip to see its cumulative stop distances and exact distance calculation.
- **Individual trips:** every active scheduled trip, including those without block assignments.
- **Unassigned trips:** blank `block_id` trips shown individually, never merged into a fictitious block.
- **Export CSV:** all records matching the current date/view/filters, not just the visible page. Distances are kilometers, duration/start/end fields are seconds on the GTFS service clock. Includes source SHA-256 and distance-unit assumption. Missing distances export as blank; aggregate missing-count columns identify partial totals. Formula-like text IDs receive a leading apostrophe for safe spreadsheet opening.
- **Feed details:** source URL, retrieval/import timestamps, feed version, publisher-declared dates, calendar coverage, checksum, unit evidence, and whole-feed quality.

## Calculations and data quality

**Trip distance** = `(last shape_dist_traveled − first shape_dist_traveled) / 1000` for meters. Rows are ordered by numeric `stop_sequence`; a nonzero initial cumulative distance is subtracted. No route-average, geographic, or `shapes.txt` distance is substituted. Every stop distance must be present, finite, nonnegative, and nondecreasing. Duplicate/invalid sequence values, fewer than two rows, unconfirmed units, or constant distances across distinct stop IDs make the result unavailable.

GTFS does **not prescribe a universal distance unit**. The OC Transpo flow uses the user's specified meter assumption, clearly labeled throughout. A 500-trip geometric check compares raw cumulative deltas to summed straight-line stop-coordinate distances; it is evidence of plausibility, not publisher certification. Uploaded feeds default to unconfirmed units until selected by the uploader.

**Trip duration** = last arrival minus first departure. Hours beyond `24:00:00` stay on the same service day. Missing endpoints, reversed endpoints, or malformed/decreasing supplied times invalidate the duration; blank intermediate times are allowed. This is service-clock scheduled duration, not UTC elapsed time through a daylight-saving change.

**Block running time** sums trip durations. **Block elapsed span** is latest arrival minus earliest departure. **Gaps** are uncovered time intervals between trips. Overlaps are flagged and measured as duplicate scheduled occupancy (sum of durations minus interval union); gaps need not be pure layovers. Span/gaps/overlap totals are unavailable if any trip duration is invalid. Partial distance/running-time aggregates sum known values and show missing counts; if every value is unavailable, the aggregate is unavailable too.

**Service dates:** weekly `calendar.txt` rules are applied, then `calendar_dates.txt` additions and removals. Different weekday/weekend/holiday services are never blindly summed. Feed calendar coverage can extend beyond `feed_info` dates; the interface warns when a selection is outside the declared horizon. Selecting a date with no service returns an empty result. Multiple agencies/timezones require separate analysis for cross-timezone blocks.

**Scope:** scheduled revenue trips only. Deadhead, depot movements, and actual traveled mileage are not inferred. Frequency-based trip templates are flagged and excluded rather than counted once or assigned invented departures; expansion of `frequencies.txt` is not implemented. Undefined service IDs cannot appear in dated results and are reported. This is an analytics portal, not a complete GTFS conformance validator.

## Feed source and findings

OC Transpo is the confirmed initial source:

- [Official developer portal](https://nextrip-public-api.developer.azure-api.net/)
- [Static GTFS download](https://oct-gtfs-emasagcnfmcgeham.z01.azurefd.net/public-access/GTFSExport.zip)
- [GTFS Schedule reference](https://gtfs.org/documentation/schedule/reference/)

The December 8, 2026 snapshot contains 112,680 trip records and 4,478,452 stop times. `feed_info` declares December 6, 2026–January 23, 2027; calendar records extend to April 17, 2027. 28,150 trips, including current rail services and many future-pattern trips, have constant zero distances across distinct stops; the app treats these as unavailable. See [VERIFICATION.md](VERIFICATION.md) for measured checks and a reproducible example. Feed versions and results change after refresh.

## Source preservation and local files

GTFS ZIPs are read only. No GTFS records, ZIP members, or archive permissions are rewritten. The importer tests ZIP integrity and reads CSV members directly without extracting arbitrary archive paths. Downloaded/uploaded ZIPs, provenance sidecars, current-feed pointer, and analytics caches stay under `data/`, which Git ignores. A failed import retains the previous loaded feed. Uploads are limited to 200 MB compressed / 3 GB declared uncompressed. Retained imports are not automatically deleted; remove unused files under `data/` when the app is stopped.

The HTTP server is intended for a trusted local workstation, not a multi-user production deployment. Upload/refresh requests require a custom same-origin header. There is no telemetry, login, external font, or runtime JavaScript CDN.

## Tests and development

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile app.py engine.py
# Optional JavaScript syntax check if Node is available:
node --check static/app.js
```

The 22-test suite uses newly created synthetic GTFS ZIPs and checks numeric sequence sorting, nonzero first distances, 24+ hour times, missing/invalid/nonmonotonic/constant distances, unknown/kilometer units, duration validation, gaps/overlaps, partial totals, service exceptions, block joins, route-filter scope, unassigned trips, frequency exclusion, source immutability, cache reuse, CSV formula escaping, the HTTP API, upload success, failed-import retention, and export. Synthetic ZIP entries explicitly use Unix mode 0644. GitHub Actions runs the Python suite.

Files: `app.py` serves the UI/API and imports; `engine.py` parses, indexes, calculates and filters; `static/` is the browser interface; `tests/` contains calculation/integration tests. Everything uses Python's standard library and vanilla browser JavaScript.
