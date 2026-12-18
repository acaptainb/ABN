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

## Checked by Grok

Checked again on 2026-12-17 against the live reference pages (not the older `swagger.json` on GitHub, which does not list the stream or maintenance routes). No token was used. `api.samsara.com` was not called except a docs URL that 404'd.

What the pages say, and what the worker does:

- Lists are `data` plus `pagination.endCursor` / `hasNextPage`, and the next page is `after`. Confirmed: [pagination](https://developers.samsara.com/docs/pagination).
- Stats feed and history return **arrays** of events (`gps[]`, `obdOdometerMeters[]`, `gpsOdometerMeters[]`, `faultCodes[]`), each with `time`. A GPS event is `latitude`, `longitude`, `speedMilesPerHour`, `headingDegrees`. Odometer is `value` in metres. Confirmed from the GitHub spec's `VehicleStatsListResponse` and the live [stats feed](https://developers.samsara.com/reference/getvehiclestatsfeed). The fault guide's snapshot example shows one object; the feed and history are arrays. The worker accepts either.
- Max 3 stat types. Live GPS is one call: `types=gps,obdOdometerMeters,gpsOdometerMeters`. Faults are a separate call, `types=faultCodes`. [Stats feed](https://developers.samsara.com/reference/getvehiclestatsfeed).
- J1939 lamps are `stopIsOn`, `warningIsOn`, `protectIsOn`, `emissionsIsOn`. A code is `spnId` + `fmiId` plus the two descriptions. OBD-II short codes sit on `confirmedDtcs` / `permanentDtcs` (`dtcShortCode`, `dtcDescription`). Stop lamp means severity `stop`; any other lamp means `warning`. [Fault monitoring](https://developers.samsara.com/docs/fault-monitoring).
- Vehicles: `id`, `name`, `vin`, `licensePlate`, `make`, `model`, `year`. [List vehicles](https://developers.samsara.com/reference/listvehicles).
- Drivers: `id`, `name`, `driverActivationStatus`. The same object also has `phone`, `licenseNumber`, and `username`. Those are not stored. [List drivers](https://developers.samsara.com/reference/listdrivers).
- Assignments: `filterBy` is required (`vehicles` or `drivers`). `startTime` defaults to now, so `?filterBy=vehicles` alone is an empty window. The worker sends the last 24 hours. [Assignments](https://developers.samsara.com/reference/getdrivervehicleassignments).
- DVIRs: `id`, `safetyStatus` (`safe`/`unsafe`/`resolved`), `type` (`preTrip`/`postTrip`/`mechanic`/`unspecified`), `vehicle.id`, `trailerName`, `odometerMeters`, `endTime`, `authorSignature.signatoryUser.name`. [Stream DVIRs](https://developers.samsara.com/reference/getdvirs).
- Defects: `id`, `defectType`, `comment`, `createdAtTime`, `resolvedAtTime`, `isResolved`, `vehicle.id`. [Stream defects](https://developers.samsara.com/reference/streamdefects).
- `GET /maintenance/preventive/schedules` is the template (title, distance interval, date interval). It has no per-truck due date. Due dates are `GET /maintenance/preventive/upcoming`: `asset.id`, `schedule.id`, `status` (`overdue` / `upcoming` / `unknown`), `nextTime`, `nextOdometer` (metres), `nextEngineHours`, `dueInDays`, `currentOdometer`. There is no "due soon" status; a soon date is `upcoming` with a small `dueInDays`. That route is still marked beta. [Schedules](https://developers.samsara.com/reference/listpreventivemaintenanceschedules), [upcoming](https://developers.samsara.com/reference/listupcomingpreventivemaintenance).
- Work orders: `id`, `assetId`, `description`, `status`, `createdAtTime`, `dueAtTime`, `completedAtTime`, `odometerMeters`, `totalCost.amount` (dollars as a string), `maintenanceSite.name`, `closingNotes`. [Stream work orders](https://developers.samsara.com/reference/streamworkorders).
- HOS clocks: `driver.id`, `currentDutyStatus.hosStatusType`, and `clocks.drive.driveRemainingDurationMs`, `shift.shiftRemainingDurationMs`, `cycle.cycleRemainingDurationMs`, `break.timeUntilBreakDurationMs`. [HOS clocks](https://developers.samsara.com/reference/gethosclocks).
- Errors are `{"message", "requestId"}`. 429 sends `Retry-After` in seconds, and the example is fractional (`0.40235`). [Rate limits](https://developers.samsara.com/docs/rate-limits).
- Cursors expire after 30 days ([pagination](https://developers.samsara.com/docs/pagination)). The pages do not say which HTTP status an expired cursor gets. A 400, 404, or 422 whose message mentions "cursor" restarts that feed. Anything else in that range, except 401, is `no_access` for that feed only.

Could not confirm: the exact status code for an expired cursor; whether a missing plan is 403 or 404 (both become `no_access`); the 5 s / 5 min GPS cadence and the Essentials / Premier plan table (left as written above; not re-opened).

Token permissions to tick, all Read, no Write:

| Where | Tick |
| --- | --- |
| Vehicles | Read Vehicles |
| Vehicles | Read Vehicle Statistics |
| Drivers | Read Drivers |
| Assignments | Read Assignments |
| Maintenance | Read DVIRs |
| Maintenance | Read Defects |
| Preventive Maintenance | Read Preventive Maintenance Schedules |
| Preventive Maintenance | Read Upcoming Preventive Maintenance |
| Work Orders | Read Work Orders |
| Compliance | Read ELD Compliance Settings (US) |

Kept GPS is at most one point per truck per 30 seconds, plus a moving/stopped change. For 25 trucks that is about 2,880 points per truck per day, about 72,000 points a day. Measured on a scratch database with 36,025 points (25 trucks, 12 hours): the live-map lookup was 9 ms, the on-time engine 18 ms, one truck's 12 hours (what state miles reads) 1.4 ms, the insights odometer check 0.4 ms, and a fuel-check nearest-point lookup 0.7 ms.

For the pages: feed names are `vehicles`, `drivers`, `assignments`, `gps`, `odometer` (same pull as gps), `faults`, `dvirs`, `defects`, `schedules`, `work_orders`, `hos`, plus `history` while a backfill is in progress. A person's match uses `match_reason` `chosen by hand` and is left alone. Schedule `status` is Samsara's word (`overdue`, `upcoming`, `unknown`); `due_on`, `due_miles`, and `due_hours` come from the upcoming route. Work-order `cost_cents` is the dollar amount times 100. `copied_to` is never set by the worker. HOS is written only after a driver is confirmed, and `duty_status` is `offDuty`, `sleeperBed`, `driving`, `onDuty`, `yardMove`, or `personalConveyance`. `driver_clocks` minutes are the remaining milliseconds divided by 60000. GPS `device_id` is `samsara:<vehicle id>`. Account `refused` means the worker will not call until something sets `status` back to `new`.

## After review (Claude, 2026-12-17)

- A feed is read again from the start when the confirmed matches change (`samsara_feeds.matched`), so a truck matched or added later still gets its faults, inspections, schedules and work orders.
- `match_reason` `unmatched by hand` is a person's decision too, like `chosen by hand`.
- A truck that ever sent an engine odometer (`samsara_vehicles.engine_odometer`) never falls back to Samsara's GPS odometer.
- Setting an account's `status` to `new` ("Check again", a new token, Resume) retries refused and failed feeds at once.
- Samsara vehicles ABN doesn't know can be added as ABN trucks from Admin → Samsara.
- One account is shown on the page. The worker can read several; the page needs work if the company has more than one.
