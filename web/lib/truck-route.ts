/**
 * Truck roads for the live map.
 *
 * A real answer from Valhalla is an encoded polyline (precision 6) plus miles.
 * When that server is off, the load keeps a straight line through its stops, stored as JSON,
 * and the map marks it "estimate". The page writes the estimate immediately and does not wait
 * on Valhalla. Miles for an estimate are straight-line miles times 1.2, the same pad the GPS
 * ETA already uses. A real road uses the miles Valhalla returned, with no second pad.
 *
 * The truck we ask for is a tractor with a 53 ft trailer: 13 ft 6 in high, 8 ft 6 in wide, about 70 ft long,
 * 80,000 lb in total. A load's own weight is only its cargo, so it can raise that total but never lower it.
 */
import { decodePolyline6, encodePolyline6 } from "../app/(app)/map/polyline.ts";

export type LonLat = [number, number];

const EARTH_MI = 3958.7613;

export const TRUCK = {
  heightM: 4.11,
  widthM: 2.59,
  lengthM: 21.5,
  weightTonnes: 36.287,
  emptyLbs: 35000,
  axleLoadTonnes: 9.07,
};

export function milesBetween(a: LonLat, b: LonLat): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const lat1 = rad(a[1]);
  const lat2 = rad(b[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isEstimateRoute(raw: string | null | undefined): boolean {
  return !!raw && raw.trim().startsWith("[");
}

/** Road miles, then the same break pad as app.ingest GPS: 30 min each 8 hours, 10 hours each 11. */
export function driveHours(roadMiles: number): number {
  const drive = Math.max(0, roadMiles) / 55;
  return drive + Math.floor(drive / 8) * 0.5 + Math.floor(drive / 11) * 10;
}

export function etaFromMiles(roadMiles: number, from: Date): Date {
  return new Date(from.getTime() + driveHours(roadMiles) * 3_600_000);
}

export function riskAt(eta: Date, deadline: Date | null): "ok" | "at_risk" | "late" {
  if (!deadline) return "ok";
  if (eta.getTime() > deadline.getTime()) return "late";
  if (eta.getTime() > deadline.getTime() - 60 * 60 * 1000) return "at_risk";
  return "ok";
}

export function straightEstimate(stops: { lat: number; lon: number }[]): { polyline: string; miles: number } {
  const coords: LonLat[] = stops.map((s) => [s.lon, s.lat]);
  let crow = 0;
  for (let i = 1; i < coords.length; i++) crow += milesBetween(coords[i - 1], coords[i]);
  return { polyline: JSON.stringify(coords), miles: Math.round(crow * 1.2 * 10) / 10 };
}

/** A driving route that follows roads. Used when our truck router is not running, so the map is not a straight line. */
export function osrmUrl(stops: { lat: number; lon: number }[]): string {
  const path = stops.map((s) => `${s.lon},${s.lat}`).join(";");
  return `https://router.project-osrm.org/route/v1/driving/${path}?overview=full&geometries=geojson`;
}

export function parseOsrm(body: unknown): { polyline: string; miles: number } | null {
  const route = (body as { routes?: { distance?: number; geometry?: { coordinates?: LonLat[] } }[] } | null)?.routes?.[0];
  const coords = route?.geometry?.coordinates;
  if (!coords || coords.length < 8 || route?.distance == null) return null;
  return { polyline: encodePolyline6(coords), miles: Math.round((route.distance / 1609.344) * 10) / 10 };
}

export function valhallaRequest(stops: { lat: number; lon: number }[], cargoLbs: number | null) {
  const weight = Math.max(TRUCK.weightTonnes, ((cargoLbs ?? 0) + TRUCK.emptyLbs) / 2204.6226218);
  return {
    locations: stops.map((s) => ({ lat: s.lat, lon: s.lon })),
    costing: "truck" as const,
    costing_options: {
      truck: {
        height: TRUCK.heightM,
        width: TRUCK.widthM,
        length: TRUCK.lengthM,
        weight: Math.round(weight * 1000) / 1000,
        axle_load: TRUCK.axleLoadTonnes,
      },
    },
    directions_options: { units: "miles" as const },
  };
}

type ValhallaJson = {
  trip?: { legs?: { shape?: string }[]; summary?: { length?: number; time?: number } };
};

/** Pull miles, drive time, and one polyline out of a Valhalla /route body. Null if it is not a route. */
export function parseValhalla(body: unknown): { polyline: string; miles: number; seconds: number } | null {
  const trip = (body as ValhallaJson | null)?.trip;
  const legs = trip?.legs ?? [];
  const merged: LonLat[] = [];
  for (const leg of legs) {
    if (!leg.shape) continue;
    const decoded = decodePolyline6(leg.shape);
    if (merged.length && decoded.length) merged.push(...decoded.slice(1));
    else merged.push(...decoded);
  }
  const miles = trip?.summary?.length;
  if (merged.length < 2 || miles == null || !Number.isFinite(miles)) return null;
  return { polyline: encodePolyline6(merged), miles: Math.round(miles * 10) / 10, seconds: Number(trip?.summary?.time ?? 0) };
}

function nearest(line: LonLat[], point: LonLat): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < line.length; i++) {
    const d = milesBetween(line[i], point);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function along(line: LonLat[], from: number, to: number): number {
  const [i, j] = from <= to ? [from, to] : [to, from];
  let m = 0;
  for (let k = i; k < j; k++) m += milesBetween(line[k], line[k + 1]);
  return m;
}

/** Miles from the truck to the next stop. A real road is measured along the line. An estimate is straight miles times 1.2. */
export function milesToStop(line: LonLat[], here: LonLat, stop: LonLat, estimate: boolean): number {
  if (estimate || line.length < 2) return Math.round(milesBetween(here, stop) * 1.2 * 10) / 10;
  const i = nearest(line, here);
  const hop = milesBetween(here, line[i]);
  if (hop > 15) return Math.round(milesBetween(here, stop) * 1.2 * 10) / 10;
  return Math.round((along(line, i, nearest(line, stop)) + hop) * 10) / 10;
}

export type Leg = {
  miles: number;
  eta: string;
  risk: "ok" | "at_risk" | "late";
  empty: boolean;
  estimate: boolean;
};

export function planLeg(opts: {
  line: LonLat[];
  here: LonLat;
  stop: LonLat;
  estimate: boolean;
  pickup: boolean;
  appt: string | null;
  now?: Date;
}): Leg {
  const now = opts.now ?? new Date();
  const miles = milesToStop(opts.line, opts.here, opts.stop, opts.estimate);
  const eta = etaFromMiles(miles, now);
  const deadline = opts.appt ? new Date(opts.appt) : null;
  return { miles, eta: eta.toISOString(), risk: riskAt(eta, deadline && Number.isFinite(deadline.getTime()) ? deadline : null), empty: opts.pickup, estimate: opts.estimate };
}
