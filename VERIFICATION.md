# Verification — December 8, 2026

## Calculation and API checks

22 Python tests passed locally, including the HTTP upload/import/export tests, without skips in the full run. Calculation cases cover unordered stop rows, a nonzero first cumulative distance, 24+ times, invalid/missing/nonmonotonic/constant distances, unknown units, calendar exceptions, date-scoped block joins, route selection across a whole block, missing block IDs, overlaps/gaps, partial aggregates, and frequency-template exclusion. HTTP tests cover successful upload, invalid upload retaining the previous feed, refresh orchestration (network download mocked), export, and same-origin write checks. Python compilation and JavaScript syntax checks passed.

## Live GTFS cross-check

Downloaded from OC Transpo's official static-feed link on December 8, 2026. SHA-256:

```text
9ea779af90088c5f380ea98981cbbdfd16e2b4ab7550f59699330cdbb091b7d6
```

Feed facts: 112,680 trip records, 4,478,452 stop-time rows, 353 route records representing 177 route labels. `feed_info` version `S1000531--` declares December 6, 2026–January 23, 2027. The calendar records extend to April 17, 2027. 28,150 trip records have constant cumulative distance across distinct stop IDs and are treated as unavailable; all trip durations were usable. The median raw-distance / stop-coordinate-meter ratio across 500 sampled eligible trips was 1.1129, supporting the explicitly selected meter assumption.

`scripts/verify_feed.py` independently reads the original CSV members, applies calendar rules/exceptions, sorts each selected trip's stops, computes endpoint distance and duration, and checks every selected trip and every block total against the index. On December 8:

| Measure | Result |
|---|---:|
| Active trips | 8,281 |
| Assigned blocks | 857 |
| Trips in assigned blocks | 8,279 |
| Trips without block_id | 2 |
| Known scheduled distance | 115,022.72502 km — partial |
| Trips with unavailable distance | 835: Route 1 = 467; Route 2 = 184; Route 4 = 184 |
| Assigned trips with unavailable distance | 833 |
| All-trip running time | 19,606,125 s |
| Assigned-trip running time | 19,603,490 s |

The zero-distance issue affects current rail trips as well as many future-pattern trips. Unknown distance is never silently filled using geometry or a route average.

A fully measured example is **block 63-01** on December 8: 17 trips across routes 75, 256, 66, and 63; **510.49352 km**, **17h 57m running**, **21h 34m elapsed**, **3h 37m gaps**, no overlap. Trip 30109110 is **25.83071 km**, from cumulative 0 to 25,830.71 meters, and **57 minutes**, from 03:02 to 03:59. The block's final arrival is 24:36, retained on the selected service date.

Reproduce against the same local snapshot:

```bash
python3 scripts/verify_feed.py data/oc-transpo-2026-12-08.zip --date 2026-12-08 --output data/live-verification.json
```

The script is a cross-check for this feed's available columns; it is not a general GTFS validator. A later feed refresh will have a different checksum and possibly different results.

## Browser checks

Checked the local app in Opera through its real browser UI:

- Main view populated from the Python API with December 8 totals.
- Route 19 selected 23 entire active blocks (237 trips); other routes within those blocks remained included.
- Block 63-01 showed all 17 trips and nonzero timeline segment widths; trip 30109110 showed the exact stop-time inputs.
- December 20 showed 389 blocks / 4,571 trips, with every kilometer distance unavailable and explicitly flagged.
- The browser-downloaded December 20 CSV contained all 389 blocks, blank distances, and missing counts equal to each block's trip count.
- Unassigned trips view showed exactly the two active trips lacking block IDs.
- Browser warning/error log inspection returned no entries during the initial drilldown checks.

## Source content and archive metadata

ZIP CRC/integrity test passed. The SHA-256 before and after read-only investigation matches the imported checksum, confirming the entire archive—including every GTFS member's bytes, names, and metadata—remained unchanged. The independent report records all nine member names, CRCs, uncompressed sizes, `create_system`, and `external_attr`.

`zipinfo -l` was inspected: the supplied publisher archive has DOS/FAT origin (`create_system=0`) and `external_attr=0` for its entries; it does **not** store explicit Unix 0644 modes. Those original metadata were preserved. No corrected/rebuilt GTFS ZIP is delivered, and no permission normalization or GTFS data edits were performed. SQLite caches and CSV analytics exports are separate files. Synthetic test ZIPs are newly created with explicit Unix 0644 entries.
