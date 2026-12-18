# Samsara in ABN: the shared plan

Facts checked on 2026-12-17 in Samsara's own docs (developers.samsara.com, kb.samsara.com).
The company says its trucks use Samsara and that it can see Maintenance there. The token comes later. Until then everything runs against a fake Samsara on this PC.

## What we want
1. Trucks on ABN's live map from the truck itself, with odometer.
2. Maintenance: engine faults, driver inspections and defects, service schedules, work orders, next to ABN's own maintenance.
3. Paste a token once, confirm which Samsara vehicle is which truck, done.
4. Past positions for the fuel checks (rules F5 and M1): was the truck at the pump?

ABN only reads. It never writes to Samsara.

## Samsara API facts
- Base `https://api.samsara.com`, header `Authorization: Bearer <token>`, from a server only (no browser calls).
- Lists: `data` plus `pagination { endCursor, hasNextPage }`; the next page is `?after=<endCursor>`.
- `GET /fleet/vehicles/stats/feed?types=gps,obdOdometerMeters,gpsOdometerMeters` (max 3 types). First call: last known values and a cursor. Later calls: everything since. When `hasNextPage` is false, wait at least 5 s. Cursors keep short outages from losing data.
- GPS comes every 5 s while the vehicle is on, every 5 min when off or idling. `faultCodes` is another type on the same feed.
- `GET /fleet/vehicles/stats/history?types=&startTime=&endTime=` for past data.
- `GET /fleet/vehicles`: id, name, vin, licensePlate, make, model, year, externalIds.
- `GET /fleet/driver-vehicle-assignments?filterBy=vehicles`.
- `GET /dvirs/stream?startTime=`, `GET /defects/stream?startTime=` (RFC 3339).
- `GET /maintenance/preventive/schedules`, `GET /maintenance/work-orders/stream?startTime=`.
- `GET /fleet/hos/clocks`.
- Odometer is in metres. Fault codes: J1939 (SPN/FMI) on heavy trucks, or P-codes.
- Limits: 150 requests/s per token, usually 5/s per endpoint. 429 carries `Retry-After`.
- Plans: stats, DVIRs, defects and the old maintenance list need Telematics Essential. HOS and IFTA need Essential Plus. Fuel and idling reports need Premier. The Maintenance menu needs a Maintenance licence. So one kind of data can be refused while the rest works.
- 401 = bad token. Missing permission or plan: the docs do not show one fixed answer, so treat any 403, and a 4xx on one endpoint only, as "no access to this kind of data".

## The contract: migration 0071 (done, tested; do not edit without asking)
| Table | Written by | What |
| --- | --- | --- |
| `samsara_accounts` | web: label, token, active · worker: status, last_ok_at, last_error | The web app can set `api_token` and can never read it. The worker reads it with `app.samsara_token(id)`. |
| `samsara_feeds` | worker | One line per feed: cursor, status `ok / error / no_access`, last_ok_at, items. |
| `samsara_vehicles` | worker: details and suggestions · web: the decision | `match`: none, suggested, confirmed, ignored. |
| `samsara_drivers` | same | Name only. Never store licence number, phone or login name. |
| `gps_positions` | worker | `source = 'samsara'`, `device_id = 'samsara:<vehicle id>'`, miles and mph. |
| `truck_faults`, `truck_inspections`, `inspection_defects` | worker | See the column comments. |
| `external_maintenance` | worker · web sets only `copied_to` | Schedules and work orders. |
| `driver_clocks` | worker | Only if the plan has it. |

Rules
- Only a **confirmed** vehicle writes positions, faults or maintenance for a truck. Same VIN: the worker confirms it by itself. Same unit number or plate: suggestion only. A decision a person made is never changed by the worker.
- Samsara's work orders and schedules never change profit, dispatch or ABN's own maintenance. A person presses "Add to ABN", which makes a `service_records` row and fills `copied_to`, once.
- `match = 'none'` with `match_reason = 'unmatched by hand'` is a person's decision too: the worker does not match or suggest that row again.
- A service schedule comes back: when its next due date or miles move forward, the worker clears `copied_to`, so the next service can be added too. A work order is added once.
- A refused feed (`no_access`) never stops the others and is shown calmly: "Not in your Samsara plan, or the token doesn't allow it".
- New token or account switched on: status goes to `new`; the worker picks it up within 15 s.
- Never print, log or store the token anywhere else. Not in errors, not in tests.
- `ABN_SAMSARA_URL` overrides the base URL; only `https://` or `http://127.0.0.1` is allowed. A demo database never calls the real Samsara.

## Who does what
- **S1 Grok (worker side):** `ingest/samsara.py`, `ingest/samsara_fake.py`, `ingest/tests/test_samsara*.py`, the `samsara` job in `ingest/worker.py`, history command in `ingest/cli.py`.
- **S2 Gemini (pages):** `web/app/(app)/admin/samsara/`, `web/app/(app)/maintenance/`, truck page, small status on the live map.
- **Claude:** migration 0071, review, joining both, and the real connection when the token arrives.
