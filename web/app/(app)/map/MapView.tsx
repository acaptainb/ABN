"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { LiveTruck } from "@/lib/fleet-live";
import { parseRoutePolyline } from "./polyline";

// MapLibre v6 runs map rendering work in a web worker; let the bundler emit it as an asset.
maplibregl.setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());

export type MapFill = {
  id: number;
  lat: number;
  lon: number;
  unit_no: string | null;
  ts: string;
  merchant: string | null;
  gallons: number | null;
  amount_cents: number;
  product: string;
  flagged: boolean;
};

export type MapFraudArc = {
  alert_id: number;
  unit_no: string | null;
  truck_id: number | null;
  merchant: string;
  distance_mi: number;
  amount_cents: number;
  gps_lat: number;
  gps_lon: number;
  fill_lat: number;
  fill_lon: number;
  ts: string | null;
};

export type MapDetention = {
  stop_id: number;
  load_id: number;
  load_number: string | null;
  unit_no: string | null;
  facility: string | null;
  city: string | null;
  state: string | null;
  lat: number;
  lon: number;
  dwell_min: number;
};

export type MapAlertItem = {
  id: number;
  rule_code: string;
  severity: string;
  title: string;
  amount_cents: number | null;
  unit_no: string | null;
  truck_id: number | null;
  lat: number | null;
  lon: number | null;
};

export type MapDriverMeta = {
  person_id: number;
  full_name: string;
  phone: string | null;
  license_expires: string | null;
  medical_card_expires: string | null;
};

export type MapKpis = {
  gross_cents: number;
  leak_cents: number;
  leak_count: number;
  on_time_pct: number | null;
  detention_active_count: number;
  detention_total_min: number;
};

type Trail = [string, number, number, number | null][];

const STYLES = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  streets: "https://tiles.openfreemap.org/styles/liberty",
};

const STATE: Record<LiveTruck["state"], [string, string]> = {
  moving: ["Moving", "#10B981"],
  stopped: ["Stopped", "#F59E0B"],
  at_stop: ["At stop", "#38BDF8"],
  silent: ["No signal", "#71717A"],
  none: ["No GPS", "#71717A"],
};

const RISK_COLOR: Record<string, string> = {
  late: "#F43F5E",
  at_risk: "#F59E0B",
  ok: "#3B82F6",
};

const usd = (c: number) =>
  (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const ct = (iso: string | null, withDay = true) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/Chicago",
        ...(withDay ? { month: "short", day: "numeric" } : {}),
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";
const ago = (m: number | null) =>
  m == null ? "" : m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const st = (k: string) => STATE[k as LiveTruck["state"]] ?? STATE.none;
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });

function initials(name: string | null): string {
  if (!name) return "—";
  const parts = name.split(/[\s,&]+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

function fmtDwell(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** 20-point quadratic Bezier curve in lon/lat space for F5 fuel fraud arcs. */
function quadraticBezierArc(
  start: [number, number],
  end: [number, number],
  steps = 20,
): { coords: [number, number][]; mid: [number, number] } {
  const mx = (start[0] + end[0]) / 2;
  const my = (start[1] + end[1]) / 2;
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dist = Math.hypot(dx, dy) || 0.01;
  // Lift control point perpendicular to the chord for crisp 2D arc separation
  const lift = Math.min(4.5, Math.max(0.25, dist * 0.28));
  const cx = mx - (dy / dist) * lift;
  const cy = my + (dx / dist) * lift;
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    coords.push([
      u * u * start[0] + 2 * u * t * cx + t * t * end[0],
      u * u * start[1] + 2 * u * t * cy + t * t * end[1],
    ]);
  }
  const mid = coords[Math.floor(steps / 2)];
  return { coords, mid };
}

export function MapView({
  trucks,
  fills,
  gpsConnected,
  gpsConfigured,
  height,
  demo,
  embedded = false,
  fraudArcs = [],
  detentions = [],
  alerts = [],
  driversByTruck = {},
  routePolylines = {},
  kpis,
}: {
  trucks: LiveTruck[];
  fills: MapFill[];
  gpsConnected: boolean;
  gpsConfigured: boolean;
  height?: number;
  demo?: boolean;
  embedded?: boolean;
  fraudArcs?: MapFraudArc[];
  detentions?: MapDetention[];
  alerts?: MapAlertItem[];
  driversByTruck?: Record<number, MapDriverMeta>;
  routePolylines?: Record<number, string>;
  kpis?: MapKpis;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const truckMarkers = useRef<maplibregl.Marker[]>([]);
  const overlayMarkers = useRef<maplibregl.Marker[]>([]);

  const [style, setStyle] = useState<keyof typeof STYLES>("dark");
  const [showFills, setShowFills] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showFraudArcs, setShowFraudArcs] = useState(true);
  const [showDetention, setShowDetention] = useState(true);
  const [deadheadRadar, setDeadheadRadar] = useState(false);
  const [ready, setReady] = useState(0);
  const [filter, setFilter] = useState<"all" | "moving" | "risk" | "silent">("all");
  const [selected, setSelected] = useState<number | null>(null);
  const [follow, setFollow] = useState(false);
  const [day, setDay] = useState(todayCT);
  const [trail, setTrail] = useState<Trail>([]);
  const [replay, setReplay] = useState<number | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const m = new maplibregl.Map({
      container: el.current,
      style: STYLES[style],
      center: [-95.7, 37.1],
      zoom: 3.7,
      minZoom: 2,
      maxZoom: 19,
      pitch: 0,
      maxPitch: 0,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true },
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new maplibregl.FullscreenControl(), "top-right");
    m.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-right");
    m.on("load", () => setReady((n) => n + 1));
    map.current = m;
    return () => {
      truckMarkers.current.forEach((mk) => mk.remove());
      truckMarkers.current = [];
      overlayMarkers.current.forEach((mk) => mk.remove());
      overlayMarkers.current = [];
      m.remove();
      map.current = null;
    };
  }, [style]);

  const visible = useMemo(
    () =>
      trucks.filter((t) =>
        filter === "all"
          ? true
          : filter === "moving"
            ? t.state === "moving"
            : filter === "risk"
              ? t.stop_risk === "late" || t.stop_risk === "at_risk"
              : t.state === "silent",
      ),
    [trucks, filter],
  );
  const sel = trucks.find((t) => t.id === selected) ?? null;

  const liveKey = day === todayCT() ? sel?.ts ?? null : null;
  useEffect(() => {
    if (selected == null) return;
    let stale = false;
    fetch(`/api/gps/trail?truck=${selected}&date=${day}`)
      .then((r) => (r.ok ? r.json() : { points: [] }))
      .then((j) => {
        if (!stale) setTrail(j.points ?? []);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [selected, day, liveKey]);

  // GeoJSON layers (fills, dashed routes, stops, solid emerald GPS breadcrumbs, 20-pt Bezier F5 arcs)
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const setSrc = (id: string, data: GeoJSON.FeatureCollection) => {
      const s = m.getSource(id) as maplibregl.GeoJSONSource | undefined;
      if (s) s.setData(data);
      else m.addSource(id, { type: "geojson", data });
    };
    const withPos = visible.filter((t) => t.lat != null);

    setSrc(
      "fills",
      fc(
        fills.map((x) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [Number(x.lon), Number(x.lat)] },
          properties: {
            unit: x.unit_no ?? "unassigned",
            ts: x.ts,
            merchant: x.merchant ?? "",
            gallons: x.gallons,
            amount: x.amount_cents,
            product: x.product,
            flagged: x.flagged,
          },
        })),
      ),
    );

    setSrc(
      "routes",
      fc(
        withPos
          .filter((t) => t.stop_lat != null || (t.load_id && routePolylines[t.load_id]))
          .map((t) => {
            const decoded = t.load_id ? parseRoutePolyline(routePolylines[t.load_id]) : [];
            const coords =
              decoded.length >= 2
                ? decoded
                : [
                    [Number(t.lon), Number(t.lat)],
                    [Number(t.stop_lon), Number(t.stop_lat)],
                  ];
            return {
              type: "Feature" as const,
              geometry: { type: "LineString" as const, coordinates: coords },
              properties: { color: RISK_COLOR[t.stop_risk ?? "ok"] ?? RISK_COLOR.ok },
            };
          }),
      ),
    );

    setSrc(
      "stops",
      fc(
        withPos
          .filter((t) => t.stop_lat != null)
          .map((t) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [Number(t.stop_lon), Number(t.stop_lat)] },
            properties: {
              unit: t.unit_no,
              kind: t.stop_kind,
              city: `${t.stop_city}, ${t.stop_state}`,
              eta: t.stop_eta,
              appt: t.stop_appt,
              risk: t.stop_risk ?? "ok",
              color: RISK_COLOR[t.stop_risk ?? "ok"] ?? RISK_COLOR.ok,
            },
          })),
      ),
    );

    setSrc(
      "trail",
      fc(
        trail.length > 1
          ? [{ type: "Feature", geometry: { type: "LineString", coordinates: trail.map((p) => [p[2], p[1]]) }, properties: {} }]
          : [],
      ),
    );

    const rp = replay != null ? trail[replay] : null;
    setSrc("replay", fc(rp ? [{ type: "Feature", geometry: { type: "Point", coordinates: [rp[2], rp[1]] }, properties: {} }] : []));

    setSrc(
      "fraud-arcs",
      fc(
        fraudArcs.map((a) => {
          const { coords } = quadraticBezierArc([Number(a.gps_lon), Number(a.gps_lat)], [Number(a.fill_lon), Number(a.fill_lat)], 20);
          return {
            type: "Feature",
            geometry: { type: "LineString", coordinates: coords },
            properties: {
              unit: a.unit_no ?? "—",
              merchant: a.merchant,
              dist: a.distance_mi,
              amount: a.amount_cents,
            },
          };
        }),
      ),
    );

    if (!m.getLayer("fills")) {
      m.addLayer({
        id: "fills",
        type: "circle",
        source: "fills",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3.5, 10, 6.5],
          "circle-color": ["case", ["get", "flagged"], "#F43F5E", "#3B82F6"],
          "circle-opacity": 0.72,
          "circle-stroke-width": 1,
          "circle-stroke-color": "#09090B",
        },
      });
      m.addLayer({
        id: "routes",
        type: "line",
        source: "routes",
        layout: { "line-cap": "round" },
        paint: { "line-color": ["get", "color"], "line-width": 2, "line-dasharray": [3, 3], "line-opacity": 0.85 },
      });
      m.addLayer({
        id: "trail",
        type: "line",
        source: "trail",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#10B981", "line-width": 3.5, "line-opacity": 0.9 },
      });
      m.addLayer({
        id: "fraud-arcs",
        type: "line",
        source: "fraud-arcs",
        layout: { "line-cap": "round" },
        paint: { "line-color": "#F43F5E", "line-width": 2.25, "line-dasharray": [4, 2], "line-opacity": 0.9 },
      });
      m.addLayer({
        id: "stops",
        type: "circle",
        source: "stops",
        paint: {
          "circle-radius": 5.5,
          "circle-color": "#09090B",
          "circle-stroke-width": 2.5,
          "circle-stroke-color": ["get", "color"],
        },
      });
      m.addLayer({
        id: "replay",
        type: "circle",
        source: "replay",
        paint: { "circle-radius": 7.5, "circle-color": "#F4F4F5", "circle-stroke-width": 3, "circle-stroke-color": "#10B981" },
      });

      const popup = (layer: string, html: (p: Record<string, unknown>) => string) => {
        m.on("click", layer, (e) => {
          const f = e.features?.[0];
          if (!f) return;
          new maplibregl.Popup({ offset: 12 })
            .setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number])
            .setHTML(html(f.properties!))
            .addTo(m);
        });
        m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
      };
      popup(
        "stops",
        (p) =>
          `<div style="font-size:12px"><b>Next ${esc(String(p.kind))} · TRK #${esc(String(p.unit))}</b><br/>${esc(String(p.city))}` +
          `<br/><span style="color:#A1A1AA">Appt ${ct(p.appt && p.appt !== "null" ? String(p.appt) : null)} CT</span>` +
          `<br/><span style="color:#A1A1AA">ETA ${ct(p.eta && p.eta !== "null" ? String(p.eta) : null)} CT</span>` +
          (p.risk === "late"
            ? '<br/><b style="color:#F43F5E">Late risk</b>'
            : p.risk === "at_risk"
              ? '<br/><b style="color:#F59E0B">At risk</b>'
              : "") +
          `</div>`,
      );
      popup(
        "fills",
        (p) =>
          `<div style="font-size:12px"><b style="font-family:monospace">${esc(String(p.unit))}</b> · ${esc(String(p.merchant))}` +
          `<br/>${p.gallons ?? "—"} gal ${esc(String(p.product))} · <b>${usd(Number(p.amount))}</b>` +
          `<br/><span style="color:#A1A1AA">${ct(String(p.ts))} CT</span>` +
          `${p.flagged ? '<br/><b style="color:#F43F5E">Flagged transaction</b>' : ""}</div>`,
      );
    }

    m.setLayoutProperty("fills", "visibility", showFills ? "visible" : "none");
    m.setLayoutProperty("routes", "visibility", showRoutes ? "visible" : "none");
    m.setLayoutProperty("stops", "visibility", showRoutes ? "visible" : "none");
    m.setLayoutProperty("fraud-arcs", "visibility", showFraudArcs ? "visible" : "none");
  }, [ready, visible, fills, showFills, showRoutes, showFraudArcs, trail, replay, fraudArcs, routePolylines]);

  // HTML Truck Markers + 24px circular Driver Avatar + click Popover
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;

    truckMarkers.current.forEach((mk) => mk.remove());
    truckMarkers.current = [];

    const withPos = visible.filter((t) => t.lat != null);
    for (const t of withPos) {
      const [label, color] = st(t.state);
      const isSelected = t.id === selected;
      const isRadarIdle = deadheadRadar && !t.load_id;
      const ringColor =
        t.stop_risk === "late"
          ? "#F43F5E"
          : t.stop_risk === "at_risk"
            ? "#F59E0B"
            : isRadarIdle
              ? "#38BDF8"
              : isSelected
                ? "#F4F4F5"
                : "#27272A";

      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex;align-items:center;gap:4px;cursor:pointer;user-select:none;";

      const pill = document.createElement("div");
      pill.style.cssText =
        `display:inline-flex;align-items:center;gap:5px;padding:2px 7px 2px 5px;border-radius:9999px;` +
        `background:#111114;border:1.5px solid ${ringColor};color:#F4F4F5;font-family:ui-monospace,monospace;` +
        `font-size:10.5px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.55);white-space:nowrap;`;

      const heading = t.heading != null ? Number(t.heading) : 0;
      const arrow =
        t.state === "moving"
          ? `<svg width="11" height="11" viewBox="0 0 24 24" fill="${color}" style="transform:rotate(${heading}deg);flex:none"><path d="M12 2L19 21L12 17L5 21L12 2Z"/></svg>`
          : `<span style="width:7px;height:7px;border-radius:50%;background:${color};display:inline-block;flex:none"></span>`;

      pill.innerHTML = `${arrow}<span>TRK #${esc(t.unit_no)}</span>`;

      const av = document.createElement("div");
      av.style.cssText =
        `width:24px;height:24px;border-radius:9999px;background:#18181B;border:1.5px solid ${ringColor};` +
        `color:#E4E4E7;display:grid;place-items:center;font-family:ui-monospace,monospace;font-size:9.5px;` +
        `font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.55);flex:none;`;
      av.textContent = initials(t.drivers);

      wrap.appendChild(pill);
      wrap.appendChild(av);

      const drv = driversByTruck[t.id];
      const phoneHtml = drv?.phone
        ? `<a href="tel:${esc(drv.phone)}" style="padding:4px 8px;border-radius:5px;border:1px solid #27272A;background:#18181B;color:#E4E4E7;font-size:11px;text-decoration:none">Call Driver</a>`
        : `<span style="padding:4px 8px;border-radius:5px;border:1px solid #27272A;color:#71717A;font-size:11px">No phone</span>`;
      const tgHref = drv ? `/people/${drv.person_id}` : `/trucks/${t.id}`;
      const cdlTxt = drv?.license_expires ? `CDL ${drv.license_expires.slice(0, 10)}` : "";
      const medTxt = drv?.medical_card_expires ? `Med ${drv.medical_card_expires.slice(0, 10)}` : "";
      const expLine = [cdlTxt, medTxt].filter(Boolean).join(" · ");

      const popHtml =
        `<div style="min-width:230px;font-size:12px;line-height:1.45">` +
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">` +
        `<b style="font-family:monospace;font-size:13px">TRK #${esc(t.unit_no)}</b>` +
        `<span style="font-size:10.5px;padding:1px 6px;border-radius:4px;background:#18181B;border:1px solid #27272A;color:${color}">${esc(label)}${t.speed_mph ? ` · ${Math.round(t.speed_mph)} mph` : ""}</span>` +
        `</div>` +
        `<div style="margin-top:4px;color:#E4E4E7">${esc(t.drivers ?? "No driver assigned")} · <span style="color:#A1A1AA">${esc(t.short_name)}</span></div>` +
        (expLine ? `<div style="margin-top:2px;font-family:monospace;font-size:10.5px;color:#A1A1AA">${esc(expLine)}</div>` : "") +
        (t.load_number
          ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid #27272A">` +
            `<b style="font-family:monospace">#${esc(t.load_number)}</b>` +
            (t.stop_city ? ` → ${esc(String(t.stop_kind ?? ""))} ${esc(t.stop_city)}, ${esc(String(t.stop_state ?? ""))}` : "") +
            (t.stop_eta ? `<div style="font-family:monospace;font-size:11px;color:#A1A1AA">ETA ${ct(t.stop_eta)} CT</div>` : "") +
            `</div>`
          : `<div style="margin-top:6px;color:#71717A;font-size:11px">Idle / Ready for dispatch</div>`) +
        `<div style="margin-top:4px;font-family:monospace;font-size:10.5px;color:#71717A">Last fix ${ct(t.ts)} (${ago(t.age_min)})</div>` +
        `<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">` +
        `${phoneHtml}` +
        `<a href="${tgHref}" style="padding:4px 8px;border-radius:5px;border:1px solid #27272A;background:#18181B;color:#93C5FD;font-size:11px;text-decoration:none">Telegram / Driver</a>` +
        `<a href="/trucks/${t.id}" style="padding:4px 8px;border-radius:5px;border:1px solid #27272A;background:#18181B;color:#E4E4E7;font-size:11px;text-decoration:none">Full Profile</a>` +
        `</div></div>`;

      const popup = new maplibregl.Popup({ offset: 14, maxWidth: "290px" }).setHTML(popHtml);

      wrap.addEventListener("click", () => {
        setSelected(t.id);
        setReplay(null);
      });

      const mk = new maplibregl.Marker({ element: wrap, anchor: "center" })
        .setLngLat([Number(t.lon), Number(t.lat)])
        .setPopup(popup)
        .addTo(m);
      truckMarkers.current.push(mk);
    }
  }, [ready, visible, selected, deadheadRadar, driversByTruck]);

  // HTML Overlays: F5 Fraud Callouts & Live Detention Badges
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;

    overlayMarkers.current.forEach((mk) => mk.remove());
    overlayMarkers.current = [];

    if (showFraudArcs) {
      for (const a of fraudArcs) {
        const { mid } = quadraticBezierArc([Number(a.gps_lon), Number(a.gps_lat)], [Number(a.fill_lon), Number(a.fill_lat)], 20);
        const card = document.createElement("a");
        card.href = `/alerts/${a.alert_id}`;
        card.style.cssText =
          "display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:4px;" +
          "background:#111114;border:1px solid rgba(244,63,94,0.55);color:#FDA4AF;font-family:ui-monospace,monospace;" +
          "font-size:10px;font-weight:600;text-decoration:none;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.6);";
        card.textContent = `F5 · ${a.unit_no ?? "?"} · ${a.distance_mi} mi · ${usd(a.amount_cents)}`;
        const mk = new maplibregl.Marker({ element: card, anchor: "center" }).setLngLat(mid).addTo(m);
        overlayMarkers.current.push(mk);
      }
    }

    if (showDetention) {
      for (const d of detentions) {
        const activeDet = d.dwell_min >= 120;
        const badge = document.createElement("a");
        badge.href = `/dispatch/loads/${d.load_id}`;
        badge.style.cssText =
          `display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:4px;` +
          `background:#111114;border:1px solid ${activeDet ? "rgba(244,63,94,0.6)" : "rgba(245,158,11,0.45)"};` +
          `color:${activeDet ? "#FB7185" : "#FBBF24"};font-family:ui-monospace,monospace;font-size:10px;font-weight:600;` +
          `text-decoration:none;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.6);`;
        badge.textContent = activeDet
          ? `DWELL: ${fmtDwell(d.dwell_min)} • DETENTION ACTIVE`
          : `DWELL: ${fmtDwell(d.dwell_min)}`;
        const mk = new maplibregl.Marker({ element: badge, anchor: "bottom" })
          .setLngLat([Number(d.lon), Number(d.lat)])
          .addTo(m);
        overlayMarkers.current.push(mk);
      }
    }
  }, [ready, fraudArcs, detentions, showFraudArcs, showDetention]);

  // Follow selected truck
  useEffect(() => {
    if (follow && sel?.lat != null && map.current) {
      map.current.easeTo({ center: [Number(sel.lon), Number(sel.lat)], duration: 800 });
    }
  }, [follow, sel?.lat, sel?.lon]);

  const pick = (t: LiveTruck) => {
    setSelected(t.id);
    setReplay(null);
    if (t.lat != null && map.current) {
      map.current.flyTo({ center: [Number(t.lon), Number(t.lat)], zoom: Math.max(map.current.getZoom(), 9) });
    }
  };

  const flyToAlert = (a: MapAlertItem) => {
    const trk = a.truck_id ? trucks.find((t) => t.id === a.truck_id) : null;
    if (trk) setSelected(trk.id);
    const lat = a.lat ?? trk?.lat ?? null;
    const lon = a.lon ?? trk?.lon ?? null;
    if (lat != null && lon != null && map.current) {
      map.current.flyTo({ center: [Number(lon), Number(lat)], zoom: 9 });
    }
  };

  const fitFills = () => {
    if (!map.current || fills.length === 0) return;
    const b = new maplibregl.LngLatBounds();
    fills.forEach((x) => b.extend([Number(x.lon), Number(x.lat)]));
    map.current.fitBounds(b, { padding: 60, maxZoom: 12 });
  };

  const counts = {
    moving: trucks.filter((t) => t.state === "moving").length,
    active: trucks.filter((t) => t.state === "moving" || t.state === "at_stop").length,
    risk: trucks.filter((t) => t.stop_risk === "late" || t.stop_risk === "at_risk").length,
    silent: trucks.filter((t) => t.state === "silent").length,
  };

  const totalAlertExposure = alerts.reduce((s, a) => s + Math.abs(a.amount_cents ?? 0), 0);

  return (
    <div className="space-y-3">
      {!embedded && kpis && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
          <Link href="/reports" className="kpi hover:border-zinc-700 transition-colors">
            <div className="label">Fleet Gross</div>
            <div className="value text-zinc-100">{usd(kpis.gross_cents)}</div>
            <div className="sub">Month booked</div>
          </Link>
          <Link href="/alerts" className="kpi hover:border-zinc-700 transition-colors">
            <div className="label">Money Leak Audit</div>
            <div className="value text-rose-400">{usd(kpis.leak_cents)}</div>
            <div className="sub font-mono">{kpis.leak_count} open flags</div>
          </Link>
          <button
            type="button"
            onClick={() => setFilter(filter === "moving" ? "all" : "moving")}
            className="kpi text-left hover:border-zinc-700 transition-colors"
          >
            <div className="label">Active Trucks</div>
            <div className="value text-emerald-400">
              {counts.active} / {trucks.length}
            </div>
            <div className="sub font-mono">{counts.moving} moving now</div>
          </button>
          <button
            type="button"
            onClick={() => setFilter(filter === "risk" ? "all" : "risk")}
            className="kpi text-left hover:border-zinc-700 transition-colors"
          >
            <div className="label">On-Time ETA %</div>
            <div className="value text-zinc-100">{kpis.on_time_pct != null ? `${kpis.on_time_pct}%` : "—"}</div>
            <div className="sub font-mono">{counts.risk} at risk / late</div>
          </button>
          <Link href="/dispatch" className="kpi hover:border-zinc-700 transition-colors">
            <div className="label">Unbilled Detention</div>
            <div className={`value ${kpis.detention_active_count > 0 ? "text-amber-400" : "text-zinc-100"}`}>
              {kpis.detention_active_count}
            </div>
            <div className="sub font-mono">{fmtDwell(kpis.detention_total_min)} live dwell</div>
          </Link>
        </div>
      )}

      <div className={embedded ? "" : "grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-3"}>
        <div className="map-page" style={height ? { height, minHeight: height } : undefined}>
          <div ref={el} className="map-canvas" />

          {/* Embedded mode keeps compact left overlay rail */}
          {embedded && (
            <div className="map-side">
              <div className="row">
                <div className="seg">
                  <button
                    type="button"
                    className={`border-0 rounded-none px-2.5 py-1 text-xs ${style === "dark" ? "bg-[#18181B] text-zinc-100" : "bg-transparent text-zinc-400"}`}
                    onClick={() => setStyle("dark")}
                  >
                    Dark
                  </button>
                  <button
                    type="button"
                    className={`border-0 rounded-none px-2.5 py-1 text-xs ${style === "streets" ? "bg-[#18181B] text-zinc-100" : "bg-transparent text-zinc-400"}`}
                    onClick={() => setStyle("streets")}
                  >
                    Streets
                  </button>
                </div>
                <label className="check small">
                  <input type="checkbox" checked={showRoutes} onChange={(e) => setShowRoutes(e.target.checked)} /> Routes
                </label>
              </div>
              {demo && gpsConnected && <div className="notice small"><b>DEMO:</b> simulated GPS.</div>}
              {!gpsConnected && (
                <div className="notice small">
                  <b>No live GPS yet.</b> {gpsConfigured ? "Waiting for first position." : "Set GPS_INGEST_TOKEN."}
                </div>
              )}
              {visible.slice(0, 12).map((t) => (
                <button key={t.id} className={`item ${t.id === selected ? "on" : ""}`} onClick={() => pick(t)}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <b className="font-mono">{t.unit_no}</b>
                    <span className="small font-mono" style={{ color: st(t.state)[1] }}>● {st(t.state)[0]}</span>
                  </div>
                  <div className="small muted truncate">{t.drivers ?? t.short_name}</div>
                </button>
              ))}
            </div>
          )}

          {/* Full Map v2 bottom-left layer toggles */}
          {!embedded && (
            <div className="absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-1.5 rounded-md border border-[#27272A] bg-[#111114] p-1.5">
              <button
                type="button"
                onClick={() => setStyle((s) => (s === "dark" ? "streets" : "dark"))}
                className="px-2 py-1 text-[11px] font-mono rounded border border-[#27272A] bg-[#09090B] text-zinc-300 hover:text-zinc-100"
              >
                {style === "dark" ? "Basemap: Dark" : "Basemap: Streets"}
              </button>
              <button
                type="button"
                onClick={() => setShowFraudArcs((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded border ${showFraudArcs ? "border-rose-500/40 bg-rose-500/15 text-rose-300" : "border-[#27272A] bg-[#09090B] text-zinc-400"}`}
              >
                Fraud Arcs ({fraudArcs.length})
              </button>
              <button
                type="button"
                onClick={() => setShowFills((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded border ${showFills ? "border-blue-500/40 bg-blue-500/15 text-blue-300" : "border-[#27272A] bg-[#09090B] text-zinc-400"}`}
              >
                TCS Stops ({fills.length})
              </button>
              <button
                type="button"
                onClick={() => setDeadheadRadar((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded border ${deadheadRadar ? "border-sky-500/40 bg-sky-500/15 text-sky-300" : "border-[#27272A] bg-[#09090B] text-zinc-400"}`}
              >
                Deadhead Radar
              </button>
              <button
                type="button"
                onClick={() => setShowRoutes((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded border ${showRoutes ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" : "border-[#27272A] bg-[#09090B] text-zinc-400"}`}
              >
                Routes
              </button>
              <button
                type="button"
                onClick={() => setShowDetention((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded border ${showDetention ? "border-amber-500/40 bg-amber-500/15 text-amber-300" : "border-[#27272A] bg-[#09090B] text-zinc-400"}`}
              >
                Detention ({detentions.length})
              </button>
              {fills.length > 0 && (
                <button
                  type="button"
                  onClick={fitFills}
                  className="px-2 py-1 text-[11px] rounded border border-[#27272A] bg-[#09090B] text-zinc-300 hover:text-zinc-100"
                >
                  Fit Fills
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right-hand Command Rail (Option B) */}
        {!embedded && (
          <aside className="flex flex-col gap-2.5 max-h-[calc(100vh-180px)] min-h-[520px] overflow-y-auto">
            {demo && gpsConnected && (
              <div className="notice small">
                <b>DEMO:</b> simulated truck positions.
              </div>
            )}
            {!gpsConnected && (
              <div className="notice small">
                <b>No live GPS yet.</b>{" "}
                {gpsConfigured ? "Endpoint active — waiting for first fix." : "Set GPS_INGEST_TOKEN and point Traccar at /api/gps/positions."}
              </div>
            )}

            {/* Monthly Leak Audit Breakdown + Active Alerts */}
            <div className="panel space-y-2.5">
              <div className="panel-head mb-0">
                <h2>Active Alerts</h2>
                <Link href="/alerts" className="text-xs text-blue-400 hover:underline">
                  All →
                </Link>
              </div>
              {alerts.length === 0 ? (
                <p className="text-xs text-zinc-500">No open alerts.</p>
              ) : (
                <>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] font-mono text-zinc-400">
                      <span>Monthly Leak Audit</span>
                      <span className="text-rose-400">{usd(totalAlertExposure)}</span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-[#18181B] overflow-hidden flex">
                      {alerts.slice(0, 5).map((a) => {
                        const w = totalAlertExposure ? (Math.abs(a.amount_cents ?? 0) / totalAlertExposure) * 100 : 20;
                        return (
                          <div
                            key={a.id}
                            style={{ width: `${Math.max(4, w)}%` }}
                            className={a.severity === "high" ? "bg-rose-500" : a.severity === "med" ? "bg-amber-500" : "bg-sky-500"}
                            title={`${a.rule_code}: ${usd(Math.abs(a.amount_cents ?? 0))}`}
                          />
                        );
                      })}
                    </div>
                  </div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {alerts.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => flyToAlert(a)}
                        className="w-full text-left rounded border border-[#27272A] bg-[#09090B] px-2.5 py-2 hover:border-zinc-700 hover:bg-[#18181B]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5">
                            <span className={`badge ${a.severity}`}>{a.rule_code}</span>
                            <span className="font-mono text-xs font-semibold text-zinc-200">{a.unit_no ?? "Fleet"}</span>
                          </span>
                          <span className="font-mono text-xs tabular-nums text-rose-400">
                            {a.amount_cents ? usd(Math.abs(a.amount_cents)) : ""}
                          </span>
                        </div>
                        <div className="mt-1 truncate text-[11px] text-zinc-400">{a.title}</div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Selected Truck Trail / Replay */}
            {sel && (
              <div className="panel space-y-2 border-zinc-700">
                <div className="flex items-center justify-between">
                  <b className="font-mono text-sm">TRK #{sel.unit_no}</b>
                  <button
                    type="button"
                    className="small"
                    onClick={() => {
                      setSelected(null);
                      setTrail([]);
                      setReplay(null);
                      setFollow(false);
                    }}
                  >
                    Close
                  </button>
                </div>
                <div className="text-xs text-zinc-400">{sel.drivers ?? "No driver assigned"}</div>
                {sel.load_id && (
                  <div className="text-xs">
                    <Link href={`/dispatch/loads/${sel.load_id}`} className="font-mono text-blue-400 hover:underline">
                      #{sel.load_number}
                    </Link>
                    {sel.stop_city ? ` → ${sel.stop_kind} ${sel.stop_city}, ${sel.stop_state}` : ""}
                    {sel.stop_eta ? ` · ETA ${ct(sel.stop_eta)}` : ""}
                  </div>
                )}
                <div className="flex items-center gap-2 text-xs">
                  <input
                    type="date"
                    value={day}
                    max={todayCT()}
                    onChange={(e) => {
                      setDay(e.target.value);
                      setReplay(null);
                    }}
                    aria-label="Day to show"
                    className="flex-1"
                  />
                  <label className="check">
                    <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
                  </label>
                </div>
                {trail.length > 1 ? (
                  <div>
                    <input
                      type="range"
                      min={0}
                      max={trail.length - 1}
                      value={replay ?? trail.length - 1}
                      onChange={(e) => setReplay(Number(e.target.value))}
                      aria-label="Replay the day"
                      className="w-full"
                    />
                    <div className="text-[11px] font-mono text-zinc-400">
                      {replay != null ? `${ct(trail[replay][0])} CT · ${trail[replay][3] ?? 0} mph` : `${trail.length} GPS fixes · drag to replay`}
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-zinc-500">No breadcrumbs on this day.</div>
                )}
              </div>
            )}

            {/* Fleet Filter + List */}
            <div className="panel flex-1 space-y-2">
              <div className="panel-head mb-0">
                <h2>Fleet ({visible.length})</h2>
              </div>
              <div className="seg small w-full flex">
                {(
                  [
                    ["all", `All ${trucks.length}`],
                    ["moving", `Mov ${counts.moving}`],
                    ["risk", `Risk ${counts.risk}`],
                    ["silent", `Off ${counts.silent}`],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setFilter(k)}
                    className={`flex-1 border-0 border-r border-[#27272A] last:border-r-0 rounded-none py-1 text-[11px] ${
                      filter === k ? "bg-[#18181B] text-zinc-100 font-medium" : "bg-transparent text-zinc-400"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="space-y-1.5 max-h-[340px] overflow-y-auto">
                {visible.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => pick(t)}
                    className={`w-full text-left rounded border p-2 transition-colors ${
                      t.id === selected
                        ? "border-zinc-500 bg-[#18181B]"
                        : "border-[#27272A] bg-[#09090B] hover:border-zinc-700 hover:bg-[#18181B]"
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-zinc-100">{t.unit_no}</span>
                      <span className="font-mono text-[11px]" style={{ color: st(t.state)[1] }}>
                        ● {st(t.state)[0]}
                        {t.state === "moving" && t.speed_mph ? ` ${Math.round(t.speed_mph)} mph` : ""}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {t.drivers ?? t.short_name}
                      {t.load_number ? ` · #${t.load_number}` : ""}
                    </div>
                    {t.stop_city && (
                      <div
                        className={`text-[11px] truncate ${
                          t.stop_risk === "late" ? "text-rose-400" : t.stop_risk === "at_risk" ? "text-amber-400" : "text-zinc-500"
                        }`}
                      >
                        → {t.stop_city}, {t.stop_state}
                        {t.stop_eta ? ` · ETA ${ct(t.stop_eta)}` : ""}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
