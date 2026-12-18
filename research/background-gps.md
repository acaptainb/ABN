# Background GPS for driver phones

Checked 17 December 2026. No accounts were created, nothing was bought, and no driver names were used. This is not legal advice.

## Answer

**Use Traccar Client on each driver's phone, pointed at ABN.** It is free on iPhone and Android, the driver sets it up once, and the only place the coordinates go is the server address typed into the app. ABN can then put those points on the live map.

**Backup: a plug-in tracker in the truck**, not another phone app. It keeps reporting when the phone is dead, swiped away, or left at home. It follows the truck, not the driver.

A website or a PWA cannot do this. Life360 cannot do this for a company: its terms, updated 9 November 2026, are for a person's own family, and they forbid commercial use and scraping. An official Life360 MCP server exists, but it is a read-only tool for the signed-in user's own circles inside an AI assistant. A member can turn off "Allow AI Agents," and it is not a feed ABN can poll for a fleet.

### What has to change in ABN before the phone works

`POST /api/gps/positions` accepts JSON. Either our shape `{ device_id, ts, lat, lon, speed_mph, heading, odometer, source }` or Traccar's server-to-server forward `{ device: { uniqueId }, position: { fixTime, latitude, longitude, speed, course } }`. The phone app does not send either.

Traccar Client speaks the OsmAnd protocol: an HTTP request with query fields `id`, `lat`, `lon`, `timestamp`, `speed` (knots by default), `bearing`. OwnTracks posts its own JSON (`lat`, `lon`, `tst`, `tid`). Overland posts GeoJSON and only deletes the points from the phone when the server answers `{"result":"ok"}`. GPSLogger can be told to call a URL we write, but it is Android only.

The smallest change is to accept the OsmAnd query on that same route, turn knots into miles per hour (the forwarder path already multiplies by 1.15078), and keep answering HTTP 200. Match `id` to the truck's GPS device id, which `app.ingest_gps` already does.

Positions from a driver's phone should be stored with source `phone`, not mixed in with a plug-in tracker. That value is not allowed yet (`panda`, `traccar`, `other` only). Do not add it until Gemini agrees to the name. Proposed name: `phone`.

## What "all the time" actually means

No App Store app sends a fresh GPS point every minute after the driver force-quits it.

Apple's location page, read 17 December 2026, says Always authorization will launch a terminated app for significant location change, visits, and region monitoring. It will not do that for ordinary GPS updates. Significant change, in OwnTracks' description of Apple's rule, is on the order of 500 meters and at most one point every five minutes. Traccar's own troubleshooting page says that if you swipe Traccar Client off the iPhone screen, the system kills it and it stops reporting until it is opened again.

Locking the screen, or leaving the app without swiping it away, is a different case. With Always location and background updates, the app can keep running. That is the setup that works. Swipe-away on an iPhone is the hole.

Android is the other way around. Swiping the app out of the recent list usually leaves a foreground service running if the driver has turned off battery optimization for it. Force stop, and the extra battery killers on some phone brands, do stop it. Android 8 and later also limits how often a background app gets locations. GPSLogger's own FAQ says background apps may only get a fix a few times an hour unless battery optimization is off.

After a reboot, iOS has no "app started at boot" broadcast. A registration for significant-change or a region can wake the app later. I did not confirm that on a device. Android can start a tracker at boot only if the app asks for that and the vendor killer allows it. I did not confirm Traccar Client's boot flag.

A driver can always switch tracking off: location permission, uninstall, or swipe-away on iPhone. We notice because the truck's last point stops getting younger. That is what the map's "last seen" state is for.

## Comparison

Costs are for 15 drivers, software only, unless a row says hardware. "Our server" means the coordinates are posted to ABN, not only shown inside someone else's app.

| Option | iPhone | Android | After leaving the app | After swipe-away | After reboot | How often | Battery | Cost for 15 | Driver setup | Driver can stop it | Who else gets the points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Traccar Client | Yes | Yes | Keeps going if Always is on | iPhone: stops, per Traccar's own page. Android: usually keeps going if battery optimization is off | Not confirmed on a device | Distance, time, or turn. Not a guarantee. Stationary heartbeat is off unless we turn it on | Highest accuracy leaves GPS on. No measured hours-per-day found | $0 | Install, paste our URL, allow Always, and on Android exempt the battery | Yes | Only the URL in the app. The demo URL must be replaced or Traccar's demo server gets the points |
| OwnTracks | Yes | Yes | Significant-change mode is built for this | iPhone Move mode is a normal location session and is the one that dies on force-quit. Significant-change is the mode Apple relaunches. I did not retest OwnTracks itself | Not confirmed | iPhone significant: about 500 m and at most every 5 min. Move mode default 100 m or 300 s. Android significant: about every 15 min. Android move: about every 10 s | Move mode is in the same class as navigation. Significant mode is the light one | $0 | Install, HTTP URL, basic-auth password, pick significant mode | Yes, including a manual mode that stops background reports | Only our HTTP endpoint if we set it. MQTT to a broker we don't run would be a third party |
| Overland | Yes | No | Best-effort. iOS will not honor a fixed interval | Same Apple rules. Their own site says you suggest a distance and take what iOS gives | Not confirmed | Not a fixed timer | Depends on the accuracy they ask for. Not measured here | $0 | Install, endpoint URL, bearer token | Yes | Only our server. The phone keeps points until we answer `{"result":"ok"}` |
| GPSLogger | No | Yes | WorkManager retries uploads. Doze still delays them | Their FAQ says keep it in the foreground before locking, and turn battery optimization off | Not confirmed | The interval is a minimum, not a promise. They suggest 60 seconds or more | Aggressive if GPS stays on. Doze wins if optimization stays on | $0 | Install, custom URL, Allow all the time, battery exemption | Yes | Only the URL we write |
| Our own app on `/portal` | Yes, if it is a real app, not the website | Yes | Same Apple and Android limits. The plugin does not beat the operating system | Same as above. A paid plugin does not get a special iOS exemption | Same | Whatever the plugin asks for, then whatever the OS allows | Same class as Traccar Client at the same accuracy | Apple $99 a year, Google Play $25 once, and $399 once if we buy the Transistor plugin. $0 per driver | One install of the driver app, then Always | Yes | Only ABN, if we post to our route |
| Plug-in tracker in the truck | Not a phone | Not a phone | Keeps going. The phone does not matter | Keeps going | Keeps going as long as it has power and a SIM | Typically every few minutes while the engine is on, and a slower heartbeat when parked. Exact numbers depend on the profile we set | Truck battery, not the phone. A backup cell in the tracker reports an unplug | About $50 to $130 per truck up front and about $10 a month for the SIM, from reseller listings, not a Teltonika quote. For 15 trucks, on the order of $750 to $2,000 plus about $150 a month | Nobody taps a phone. Someone plugs it into the OBD port | Unplug. We see the points stop, and many units send an unplug event | The cell carrier sees the connection. If we point the device at our server, the vendor's website does not have to |

Life360 is not in the table as a choice. It fails the rule that ABN must receive the coordinates itself, and the terms forbid using it as a business tool.

## Details

### Life360

Terms of Service, last updated 9 November 2026: the products are for individuals, not companies, schools, or churches. Accounts must be owned by a person. Commercial use, scraping, and harvesting account data are prohibited. The license is personal and non-commercial.

Privacy policy, same date: Life360 also discloses precise location to some business partners for those partners' own uses, with an opt-out in the app. That is the opposite of "only our server."

The MCP server at `https://mcp.life360.com/mcp` (docs read 17 December 2026) has one scope, `location:read`, and read-only tools for the signed-in user's circles. Locations are off unless the caller asks. History for a free circle is 48 hours, and a window is capped at 7 days. A member can turn off Allow AI Agents and then no AI client gets that member. This is not an API key a fleet can use to pull 15 drivers.

I did not run any unofficial Life360 client. I cannot confirm which ones still work this week or how often accounts get banned. Using one would break the terms above. Do not.

### Traccar Client

Docs: [client](https://www.traccar.org/client/), [configuration](https://www.traccar.org/client-configuration/), [troubleshooting](https://www.traccar.org/client-troubleshooting/), [OsmAnd protocol](https://www.traccar.org/osmand/). All read 17 December 2026. The pages do not show a published date.

The app is the official open-source client. Default server is Traccar's demo. Setup that matters: replace that URL with ours, copy the device identifier into the truck's GPS device id, set location to Always, allow background execution on iOS, and on Android allow precise location, background location, physical activity (they use it for stop detection), and a battery-optimization exception. A password can lock the settings screen so a driver does not edit the URL.

Accuracy has four steps. Highest keeps GPS on. High prefers GPS. Medium is about Wi-Fi and cell (about 100 meters on iOS, in their words). Low is coarser. Distance is the main "every N meters" control. Interval is used when distance is 0 on Android, or when accuracy is Highest. Neither is guaranteed. Stationary heartbeat is off by default, so a parked truck can go quiet until it moves. Turn the heartbeat on if the map must show "still here" while they wait at a dock.

Offline buffering stores points and retries. Without it, a failed upload is dropped.

iPhone swipe-away: their troubleshooting page says the process is killed and reporting stops. That is the fact that keeps this from being Life360. Android swipe-away is usually fine after the battery exception. Some brands kill anyway. Their page points at dontkillmyapp.com for those.

### OwnTracks

Booklet pages read 17 December 2026: [iOS](https://owntracks.org/booklet/features/ios/), [Android](https://owntracks.org/booklet/features/android/), [location modes](https://owntracks.org/booklet/features/location/), [HTTP](https://owntracks.org/booklet/tech/http/). No page date found.

HTTP mode POSTs the same JSON they would publish to MQTT, with HTTP basic auth. They tell us to use HTTPS. If the server is down, the phone queues the payload. A 2xx means it was accepted. Friends and cards are optional and we should not turn them on.

iPhone significant-change mode is the one that can run after the app is gone, at Apple's coarse rate. Move mode is the accurate one and they compare its battery use to a navigation app. From version 16 it can drop from Move to Significant when the battery falls below a threshold the user sets. Android significant mode asks for a fix about every 15 minutes and reuses locations other apps already took. Android 6 and later batch network access. Their own page says HTTP mode survives that better than MQTT, the ongoing notification has to stay, and some vendors kill the app anyway.

OwnTracks is a good second phone app if Traccar Client's iPhone swipe behavior is unacceptable and we can live with a point every several minutes. The JSON is not what ABN accepts today.

### Overland

Site and API read 17 December 2026: [overland.p3k.app](https://overland.p3k.app/), [API](https://overland.p3k.app/api). iPhone only. Open source. Posts GeoJSON batches (default 200 points) with `Authorization: Bearer`. Speed in the body is meters per second. The server must return `{"result":"ok"}` or the phone keeps the batch and tries again. Our current `{accepted, rejected}` body would make Overland retry forever unless the driver turns on "Consider HTTP 2XX Successful."

Their own description: iOS will not give you a fixed interval. You suggest a distance. That matches Apple.

Useful as an iPhone check in the test plan. Not the fleet app, because there is no Android version.

### GPSLogger

[gpslogger.app](https://gpslogger.app/) and the custom-URL FAQ, read 17 December 2026. The FAQ file's history on GitHub shows an edit note of 5 October 2024 on the "no point logged" page. Android only.

Custom URL can be a GET or POST we design, with `%LAT`, `%LON`, `%TIME`, and basic auth. Each new point can fire a request. Offline points queue unless "Discard offline locations" is on. Doze mode and Android 8's background location cap are called out in their own FAQ: turn off battery optimization, grant "Allow all the time," and still expect gaps.

Fine as the Android half of a test. Not enough on its own, because the drivers have iPhones too.

### Our own app

A page on the web cannot hold Always location. A small real app wrapped around the driver portal can. Capacitor plus a background-location plugin is the usual way. The operating system limits above still apply.

Money, from the makers' pages read 17 December 2026:

- Apple Developer Program: 99 USD per year. [Enrollment](https://developer.apple.com/programs/enroll/). Prices can differ by country. A nonprofit can ask for a waiver.
- Google Play Console: 25 USD once. [Play Console help](https://support.google.com/googleplay/android-developer/answer/6112435).
- Transistor Software Background Geolocation, the plugin people use when the free ones fall over: Starter is $399 once for one app, both iOS and Android, unlimited users. Support renews at $199 a year if we want newer releases. The key we already have keeps working without it. [Pricing](https://docs.transistorsoft.com/purchase/).

Apple's review guidelines (guidelines page dated in the fetch as 16 October 2026, section on location) say location may be used only when it is part of what the app does, and the app has to notify the user and get consent before collecting it. Google Play will not ship background location until we file a declaration, a short video, an in-app disclosure, and a privacy policy. They allow it when tracking is the point of the app, including delivery and fleet. They reject it when location is only there to keep the process alive. [Play background location](https://support.google.com/googleplay/android-developer/answer/9799150).

Installing without the public stores: Apple still wants the $99 membership for Ad Hoc or enterprise-style distribution, and device lists are a chore for 15 phones that get replaced. Google's Android Developer Console, read 17 December 2026, has a no-fee "limited distribution" plan for up to 50 devices outside Play. I did not confirm that a background-location app on that plan skips Play's declaration video. Sideloading an APK avoids the video. It does not avoid the driver having to allow the install and the battery exemption.

Build this when we want one driver app instead of Traccar Client plus the portal. Do not block the first trucks on it. The OS will not track a force-quit iPhone any better than Traccar Client does.

### A tracker in the truck

Reseller listings read 17 December 2026, not prices from Teltonika:

- Route Watch lists a Teltonika FMM00A, OBD-II or a heavy-truck 9-pin cable, at $99, then $9.99 a month with their SIM, or $14.99 a month with the hardware on loan. They say an unplug shows up on the dashboard.
- SimpleGPS lists the same kind of North America OBD unit at $52 with an annual plan or $129.99 with a monthly plan, SIM included. Their SIM dies when the subscription ends. The box stays yours.
- A Canadian shop lists an unlocked FMM80A device-only at about $104 CAD, your SIM, your server.

I did not open Teltonika's own price list, and I did not confirm the exact protocol string each of those shops ships. Teltonika devices are widely used with Traccar. If we buy device-only and point it at our host, the vendor portal is not in the path. The cell carrier still carries the packets.

This is the backup because a phone will fail the swipe test and the dead-battery test. It does not answer "where is the driver who took the car to lunch." For a trucking company the truck is usually the thing the map is about. Use it for trucks that must show up even when the phone is off. Use the phone app when the person and the truck can be in different places.

Fifteen trucks at the Route Watch hardware price is about $1,485 up front and about $150 a month. Treat that as a listing, not a quote.

## Consent and off duty

Not legal advice. I am not a lawyer, and I did not re-read every statute on 17 December 2026.

The National Conference of State Legislatures chart "Private Use of Location Tracking Devices," dated 13 September 2022, is the roundup I used: [ncsl.org](https://www.ncsl.org/technology-and-communication/private-use-of-location-tracking-devices-state-statutes). It is four years old. Confirm it before anyone is asked to install an app.

From that chart, in short:

- California Penal Code § 637.7 prohibits using an electronic tracking device to follow a person. The device is defined as something attached to a vehicle or other movable thing. The chart's exception is consent of the registered owner, lessor, or lessee of the vehicle.
- Connecticut and Delaware appear for electronic stalking or for installing a tracker on a vehicle without the owner's consent. Separate employer "electronic monitoring" notice laws in Connecticut (CGS § 31-48d) and Delaware (19 Del. C. § 705) are about monitoring on systems the employer runs. Secondary write-ups disagree on whether those notice laws name GPS at all. I did not resolve that from the statute text today.
- Several other states on the same NCSL chart restrict putting a tracker on a vehicle without the owner's consent. A company-owned truck is the cleaner case. A driver's own phone, or a driver's own car, is the one that needs their consent in writing.

I did not find a single federal statute that says a private trucking company may or may not track a phone off duty. Off-duty tracking of a personal phone is the fact pattern to take to a lawyer before anyone rolls this out. Until then, the practical rules that match the statutes above are: written consent, a sentence that says the phone keeps sending while the app is not open, a way for the driver to pause it, and no collection after they go off duty unless counsel says the state allows it. Company trucks with a plug-in tracker are a different conversation, because the thing being followed is the company's truck.

## One-day test

Two phones we own. Device ids `TEST-IPHONE` and `TEST-ANDROID`. No real driver. Do this after the OsmAnd query is accepted, or the first step will fail on purpose and that failure is the note.

1. iPhone. Install Traccar Client. Set our URL, not the demo. Allow Always. Lock the screen. Walk about 200 meters. A row should land on that device id within a few minutes.
2. Leave the app by going home, without swiping it away. Walk or drive about a mile. Count the points and note the gap.
3. Swipe it away. Cover the same mile. Traccar's page predicts zero new points. Write down what actually happened, including the iOS version.
4. Reboot. Do not open the app. Walk. Write down whether anything arrives.
5. Turn location off for the app. Confirm the map stops getting younger points.
6. Android, same five steps, once with battery optimization left on and once with Traccar Client exempted. Also try Force stop, which is not the same as swiping it out of Recents.
7. If the iPhone swipe test fails, repeat steps 1 to 3 with OwnTracks in significant-change mode and write down the gap in minutes and meters. That decides whether the coarse mode is good enough for a dock-to-dock map.

Do not install Life360 for this test.

## What I could not confirm

- Battery hours per day at each accuracy, on either platform. The docs describe the class of drain, not a number.
- Traccar Client after an iPhone or Android reboot, on a real device.
- A developer report that significant-change relaunch failed during a drive on iOS 26. One blog (Dawarich, 30 October 2026) says they have not confirmed it. I have not either.
- Teltonika's own price, and the exact server protocol on the reseller boxes.
- A paid phone-tracking product with a public per-driver price and an API that deposits coordinates on our server. Vehicle platforms such as Samsara were not priced, because ELD GPS is out of scope.
- The full text of each state statute as of today. The NCSL chart is from 2022.
- Which unofficial Life360 tools still work, and current ban rates. Not tested, and the terms forbid them.
