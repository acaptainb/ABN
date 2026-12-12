import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { anon } from "@/lib/db";

/**
 * GPS feed — ready to connect, off until GPS_INGEST_TOKEN is set.
 *
 * POST /api/gps/positions   Authorization: Bearer <GPS_INGEST_TOKEN>
 * Body: one position or an array. Accepts our shape
 *   { device_id, ts, lat, lon, speed_mph?, heading?, odometer?, source? }
 * or Traccar's position forwarding shape
 *   { device: { uniqueId }, position: { fixTime, latitude, longitude, speed (knots), course, attributes: { totalDistance } } }
 * Positions are matched to trucks by Admin → Trucks → GPS device ID (or ELD device ID).
 */
function authorized(req: NextRequest) {
  const token = process.env.GPS_INGEST_TOKEN;
  if (!token) return null;
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "") || req.nextUrl.searchParams.get("token") || "";
  const a = Buffer.from(got), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

type In = Record<string, unknown>;
function normalize(p: In) {
  if (p.position && p.device) {
    const pos = p.position as In, dev = p.device as In, attrs = (pos.attributes ?? {}) as In;
    return {
      device_id: String(dev.uniqueId ?? dev.id ?? ""), ts: String(pos.fixTime ?? pos.deviceTime ?? ""),
      lat: Number(pos.latitude), lon: Number(pos.longitude),
      speed_mph: pos.speed != null ? Number(pos.speed) * 1.15078 : null, heading: pos.course != null ? Number(pos.course) : null,
      odometer: attrs.totalDistance != null ? Number(attrs.totalDistance) / 1609.344 : null, source: "traccar",
    };
  }
  return {
    device_id: String(p.device_id ?? ""), ts: String(p.ts ?? ""), lat: Number(p.lat), lon: Number(p.lon),
    speed_mph: p.speed_mph != null ? Number(p.speed_mph) : null, heading: p.heading != null ? Number(p.heading) : null,
    odometer: p.odometer != null ? Number(p.odometer) : null, source: ["panda", "traccar"].includes(String(p.source)) ? String(p.source) : "other",
  };
}

export async function POST(req: NextRequest) {
  const ok = authorized(req);
  if (ok === null) return NextResponse.json({ error: "GPS feed not configured (set GPS_INGEST_TOKEN)" }, { status: 503 });
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }
  const items = (Array.isArray(body) ? body : [body]).slice(0, 5000).map((x) => normalize(x as In));
  let accepted = 0, rejected = 0;
  for (const p of items) {
    if (!p.device_id || !p.ts || Number.isNaN(Date.parse(p.ts)) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) { rejected++; continue; }
    const [r] = await anon<{ ok: boolean }>("select app.ingest_gps($1,$2,$3,$4,$5,$6,$7,$8) ok",
      [p.device_id, p.ts, p.lat, p.lon, p.speed_mph, p.heading, p.odometer, p.source]);
    if (r.ok) accepted++; else rejected++;
  }
  return NextResponse.json({ accepted, rejected });
}

export async function GET() {
  return NextResponse.json({ configured: Boolean(process.env.GPS_INGEST_TOKEN) });
}
