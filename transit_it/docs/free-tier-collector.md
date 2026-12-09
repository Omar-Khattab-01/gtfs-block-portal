# Free-tier collector CPU review, December 9, 2026

## Limits and account usage

Cloudflare's [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) allow 10 ms CPU per invocation, 100,000 requests per UTC day per Free account, 128 MB memory, 50 external subrequests, six simultaneous outgoing connections and five Cron triggers. A service-binding request tree is limited to 32 Worker invocations. [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) includes 5 million rows read and 100,000 rows written per UTC day, and 5 GB account storage; the [per-database limit](https://developers.cloudflare.com/d1/platform/limits/) is 500 MB. [Pages Free](https://developers.cloudflare.com/pages/platform/limits/) allows 20,000 files, 25 MiB per file and 500 builds per month.

The account dashboard showed 15,991 requests used today and five existing applications: the current and retired Pages sites, the public live API, the private collector and the daily build scheduler. D1 reported approximately 230,000 rows read, 31,000 written over the last 24 hours, and 40.37 MB stored. These windows differ: daily Worker usage resets at UTC midnight; the D1 figures were a rolling 24 hours. They are snapshots, not projected capacity guarantees.

## Changes

The public scheduled Worker captures VehiclePositions and TripUpdates, merges four trip partitions, and coordinates vehicle buckets 0–7. The new private `route-block-live-slices` Worker coordinates buckets 8–15 on its own minute Cron and processes private half-bucket requests. It has no public route, no publisher API key and the same existing D1 database. The original private collector retains the publisher credential. Public access stays read-only.

Each vehicle bucket is divided into two disjoint ID sets, including vehicles absent from the latest feed. D1 returns just the selected previous records. The two processors return raw vehicle JSON and proposed closed summaries. Only the coordinator commits both halves and their archives, together in one D1 transaction. A failed half leaves the original bucket and archives untouched. Other buckets continue. Parent catches also record a failure boundary so the next sample cannot credit movement across a known failed collection.

The public Cron uses at most 31 Worker invocations including itself: two captures, four trip merges, eight coordinators and sixteen processors. The private Cron uses 25. The daily static-feed scheduler is unchanged. Three Cron triggers are used in total, leaving two Free slots. At most two coordinators run concurrently; each launches two processors, keeping the shared connection budget bounded.

Conservatively counting every invocation gives 80,640 requests/day before browser/API traffic and the existing daily scheduler. This leaves approximately 19,000/day, shared with Pages Functions and other account tools. The normal trip/vehicle bucket write frequency is unchanged. Captures, two locks and two collection status records bring the base write model to about 57,600 rows/day, before profiles, archive/index writes, retention and failure markers. Profile timestamps update at most once per UTC day. Direct lookup for ordinary vehicle IDs avoids repeatedly scanning every bucket entry; unusual IDs retain a safe equality-based lookup. Runtime tests check D1 row accounting. A sustained full day and real visitor traffic are needed to validate headroom; no paid plan or automatic paid overflow is configured.

The static build now creates 4,096 trip indexes and spatial matcher packs containing exact original calibrated segments. A processor parses the nearby segments, rather than a full shape. Full geometry is retained as raw JSON for historical display. Matching thresholds, branch ambiguity checks, stop-times distance calibration, 15-minute healthy-feed absence rule, seven-date history and overnight handling remain unchanged. Old static snapshots and stored feed layouts remain readable. Completed path history is shared immutably instead of copied every minute; asset caches have an estimated 16 MiB cap as well as an entry limit.

Page views no longer start a background collector, avoiding HTTP `waitUntil` cancellation and traffic-driven ingestion. The two scheduled entry points own ingestion. The secondary scheduler waits for a capture from the current UTC minute and for the new dispatcher version before taking ownership during rollout. It does not replay missed samples.

## Verification

Run:

```sh
node --test transit_it/tests/*.test.mjs
python3 -m unittest discover -s transit_it/tests
npm test --prefix transit_it/realtime
node transit_it/realtime/benchmark.mjs
```

Use Node 22.22 or newer for the benchmark's main-thread CPU counter. It compares commit `045c2dc` against the current code using synthetic records, in separate processes, with garbage collection before each measurement. It reports local main-thread CPU, not Cloudflare CPU. The workload includes 535 buses, 1,722-point profiles and 0.53–0.70 MB bucket histories. A representative run measured old warm bucket median 24.09 ms; new warm processor median 6.26 ms, p95 8.74 ms; coordinator median 1.24 ms. Cold outliers remain possible and must be checked in production, not hidden by an average. Mock SQL mutation counts are calls, not billed rows written.

Tests cover exact agreement with the full geometry scan, loops, 100/115 m boundaries, matcher cell edges, service exceptions, old/new index formats, quoted vehicle IDs, duplicate GPS timestamps, outage boundaries, overnight allocation, atomic archive/state failure and retry, continued later partitions after CPU-like termination, and both scheduled handlers through actual local Workers/D1. Public reads cannot launch collection. Source GTFS ZIPs are read-only.

The official feed build (112,680 trips, 4,478,452 stop times, SHA-256 `9ea779af90088c5f380ea98981cbbdfd16e2b4ab7550f59699330cdbb091b7d6`) produced 15,727 files, 306,945,574 bytes after matcher deduplication; the largest asset was 4,594,504 bytes. Source distances and route geometry were not edited.

Production rollout and observed CPU/error results are recorded separately after deployment. Missing movement remains uncredited. This public revenue-service feed does not establish garage arrivals/departures or cover non-revenue trips.
