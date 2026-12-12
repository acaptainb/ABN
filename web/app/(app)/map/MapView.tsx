"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { LiveTruck } from "@/lib/fleet-live";

// MapLibre v6 runs map rendering work in a web worker; let the bundler emit it as an asset.
maplibregl.setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());

type Fill = { id: number; lat: number; lon: number; unit_no: string | null; ts: string; merchant: string | null; gallons: number | null; amount_cents: number; product: string; flagged: boolean };
type Trail = [string, number, number, number | null][];

// Free, key-less vector tiles from OpenStreetMap data (OpenFreeMap). Flat 2D map.
const STYLES = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  streets: "https://tiles.openfreemap.org/styles/liberty",
};
const STATE: Record<LiveTruck["state"], [string, string]> = {
  moving: ["Moving", "#44D98E"], stopped: ["Stopped", "#FFC857"], at_stop: ["At a stop", "#38D6F5"], silent: ["No signal", "#7C8AA8"], none: ["No GPS", "#7C8AA8"],
};
const RISK_COLOR = { late: "#FF5C7A", at_risk: "#FF9B57", ok: "#4F9BFF" } as Record<string, string>;
const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const ct = (iso: string | null, withDay = true) => (iso ? new Date(iso).toLocaleString("en-US", {
  timeZone: "America/Chicago", ...(withDay ? { month: "short", day: "numeric" } : {}), hour: "numeric", minute: "2-digit" }) : "—");
const ago = (m: number | null) => (m == null ? "" : m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`);
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const st = (k: string) => STATE[k as LiveTruck["state"]] ?? STATE.none;
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });

export function MapView({ trucks, fills, gpsConnected, gpsConfigured, height, demo }: {
  trucks: LiveTruck[]; fills: Fill[]; gpsConnected: boolean; gpsConfigured: boolean; height?: number; demo?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [style, setStyle] = useState<keyof typeof STYLES>("streets");
  const [showFills, setShowFills] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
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
      center: [-95.7, 37.1],      // continental US
      zoom: 3.6,
      minZoom: 2,
      maxZoom: 19,
      pitch: 0,
      maxPitch: 0,                 // keep it a flat 2D map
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
    return () => { m.remove(); map.current = null; };
  }, [style]);

  const visible = useMemo(() => trucks.filter((t) =>
    filter === "all" ? true : filter === "moving" ? t.state === "moving" : filter === "risk" ? t.stop_risk === "late" || t.stop_risk === "at_risk" : t.state === "silent"), [trucks, filter]);
  const sel = trucks.find((t) => t.id === selected) ?? null;

  // the selected truck's trail for the chosen day (today's grows as new positions arrive)
  const liveKey = day === todayCT() ? sel?.ts ?? null : null;
  useEffect(() => {
    if (selected == null) return;
    let stale = false;
    fetch(`/api/gps/trail?truck=${selected}&date=${day}`).then((r) => (r.ok ? r.json() : { points: [] }))
      .then((j) => { if (!stale) setTrail(j.points ?? []); }).catch(() => {});
    return () => { stale = true; };
  }, [selected, day, liveKey]);

  // Data layers
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const setSrc = (id: string, data: GeoJSON.FeatureCollection) => {
      const s = m.getSource(id) as maplibregl.GeoJSONSource | undefined;
      if (s) s.setData(data); else m.addSource(id, { type: "geojson", data });
    };
    const withPos = visible.filter((t) => t.lat != null);
    setSrc("fills", fc(fills.map((x) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [Number(x.lon), Number(x.lat)] },
      properties: { unit: x.unit_no ?? "unassigned", ts: x.ts, merchant: x.merchant ?? "", gallons: x.gallons, amount: x.amount_cents, product: x.product, flagged: x.flagged },
    }))));
    setSrc("routes", fc(withPos.filter((t) => t.stop_lat != null).map((t) => ({
      type: "Feature", geometry: { type: "LineString", coordinates: [[Number(t.lon), Number(t.lat)], [Number(t.stop_lon), Number(t.stop_lat)]] },
      properties: { color: RISK_COLOR[t.stop_risk ?? "ok"] ?? RISK_COLOR.ok },
    }))));
    setSrc("stops", fc(withPos.filter((t) => t.stop_lat != null).map((t) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [Number(t.stop_lon), Number(t.stop_lat)] },
      properties: { unit: t.unit_no, kind: t.stop_kind, city: `${t.stop_city}, ${t.stop_state}`, eta: t.stop_eta, appt: t.stop_appt, risk: t.stop_risk ?? "ok", color: RISK_COLOR[t.stop_risk ?? "ok"] ?? RISK_COLOR.ok },
    }))));
    setSrc("trail", fc(trail.length > 1 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: trail.map((p) => [p[2], p[1]]) }, properties: {} }] : []));
    const rp = replay != null ? trail[replay] : null;
    setSrc("replay", fc(rp ? [{ type: "Feature", geometry: { type: "Point", coordinates: [rp[2], rp[1]] }, properties: {} }] : []));
    setSrc("trucks", fc(withPos.map((t) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [Number(t.lon), Number(t.lat)] },
      properties: { id: t.id, unit: t.unit_no, co: t.short_name, net: t.net_cents, ts: t.ts, age: t.age_min, speed: t.speed_mph, state: t.state,
        color: st(t.state)[1], ring: t.stop_risk === "late" ? RISK_COLOR.late : t.stop_risk === "at_risk" ? RISK_COLOR.at_risk : "#ffffff",
        drivers: t.drivers ?? "", load: t.load_number ?? "", stop: t.stop_city ? `${t.stop_kind} · ${t.stop_city}, ${t.stop_state}` : "", eta: t.stop_eta, sel: t.id === selected },
    }))));
    if (!m.getLayer("fills")) {
      m.addLayer({ id: "fills", type: "circle", source: "fills", paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3, 10, 7],
        "circle-color": ["case", ["get", "flagged"], "#FF9B57", "#4F9BFF"],
        "circle-opacity": 0.6, "circle-stroke-width": 1, "circle-stroke-color": "#060C18",
      } });
      m.addLayer({ id: "routes", type: "line", source: "routes", layout: { "line-cap": "round" },
        paint: { "line-color": ["get", "color"], "line-width": 2, "line-dasharray": [2, 2], "line-opacity": 0.85 } });
      m.addLayer({ id: "trail", type: "line", source: "trail", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#38D6F5", "line-width": 4, "line-opacity": 0.75 } });
      m.addLayer({ id: "stops", type: "circle", source: "stops", paint: {
        "circle-radius": 6, "circle-color": "#060C18", "circle-stroke-width": 3, "circle-stroke-color": ["get", "color"] } });
      m.addLayer({ id: "trucks", type: "circle", source: "trucks", paint: {
        "circle-radius": ["case", ["get", "sel"], 12, 9],
        "circle-color": ["get", "color"],
        "circle-stroke-width": ["case", ["==", ["get", "ring"], "#ffffff"], 2, 4], "circle-stroke-color": ["get", "ring"],
      } });
      m.addLayer({ id: "replay", type: "circle", source: "replay", paint: {
        "circle-radius": 8, "circle-color": "#ffffff", "circle-stroke-width": 3, "circle-stroke-color": "#38D6F5" } });
      m.addLayer({ id: "truck-labels", type: "symbol", source: "trucks", layout: {
        "text-field": ["get", "unit"], "text-offset": [0, 1.5], "text-size": 12, "text-font": ["Noto Sans Bold"],
      }, paint: { "text-color": "#ffffff", "text-halo-color": "#060C18", "text-halo-width": 1.5 } });
      const popup = (layer: string, html: (p: Record<string, unknown>) => string, onClick?: (p: Record<string, unknown>) => void) => {
        m.on("click", layer, (e) => {
          const f = e.features?.[0];
          if (!f) return;
          onClick?.(f.properties!);
          new maplibregl.Popup({ offset: 12 }).setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number]).setHTML(html(f.properties!)).addTo(m);
        });
        m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
      };
      popup("trucks", (p) => `<b>Truck ${esc(String(p.unit))}</b> · ${esc(String(p.co))}<br/>${esc(st(String(p.state))[0])}${p.speed ? ` · ${p.speed} mph` : ""}`
        + (p.drivers ? `<br/>${esc(String(p.drivers))}` : "")
        + (p.load ? `<br/>Load ${esc(String(p.load))}${p.stop ? ` → ${esc(String(p.stop))}` : ""}${p.eta && p.eta !== "null" ? `<br/>ETA ${ct(String(p.eta))} CT` : ""}` : "")
        + (p.net != null && p.net !== "null" ? `<br/>Month net: ${usd(Number(p.net))}` : "")
        + `<br/><span style="color:#8a9bbd">Last fix ${ct(String(p.ts))} CT (${ago(Number(p.age))})</span>`, (p) => { setSelected(Number(p.id)); setReplay(null); });
      popup("stops", (p) => `<b>Next ${esc(String(p.kind))} · truck ${esc(String(p.unit))}</b><br/>${esc(String(p.city))}`
        + `<br/>Appointment ${ct(p.appt && p.appt !== "null" ? String(p.appt) : null)} CT<br/>ETA ${ct(p.eta && p.eta !== "null" ? String(p.eta) : null)} CT`
        + (p.risk === "late" ? '<br/><b style="color:#FF5C7A">Will be late</b>' : p.risk === "at_risk" ? '<br/><b style="color:#FF9B57">May be late</b>' : ""));
      popup("fills", (p) => `<b>${esc(String(p.unit))}</b> · ${esc(String(p.merchant))}<br/>${p.gallons ?? "—"} gal ${esc(String(p.product))} · ${usd(Number(p.amount))}<br/><span style="color:#8a9bbd">${ct(String(p.ts))} CT</span>${p.flagged ? '<br/><b style="color:#FF9B57">Flagged</b>' : ""}`);
    }
    m.setLayoutProperty("fills", "visibility", showFills ? "visible" : "none");
    m.setLayoutProperty("routes", "visibility", showRoutes ? "visible" : "none");
    m.setLayoutProperty("stops", "visibility", showRoutes ? "visible" : "none");
  }, [ready, visible, fills, showFills, showRoutes, trail, replay, selected]);

  // follow the selected truck as it moves
  useEffect(() => {
    if (follow && sel?.lat != null && map.current) map.current.easeTo({ center: [Number(sel.lon), Number(sel.lat)], duration: 800 });
  }, [follow, sel?.lat, sel?.lon]);

  const pick = (t: LiveTruck) => {
    setSelected(t.id); setReplay(null);
    if (t.lat != null && map.current) map.current.flyTo({ center: [Number(t.lon), Number(t.lat)], zoom: Math.max(map.current.getZoom(), 9) });
  };
  const fitFills = () => {
    if (!map.current || fills.length === 0) return;
    const b = new maplibregl.LngLatBounds();
    fills.forEach((x) => b.extend([Number(x.lon), Number(x.lat)]));
    map.current.fitBounds(b, { padding: 60, maxZoom: 12 });
  };
  const counts = { moving: trucks.filter((t) => t.state === "moving").length, risk: trucks.filter((t) => t.stop_risk === "late" || t.stop_risk === "at_risk").length,
    silent: trucks.filter((t) => t.state === "silent").length };

  return (
    <div className="map-page" style={height ? { height, minHeight: height } : undefined}>
      <div ref={el} className="map-canvas" />
      <div className="map-side">
        <div className="row">
          <div className="seg">
            <a href="#" className={style === "dark" ? "on" : ""} onClick={(e) => { e.preventDefault(); setStyle("dark"); }}>Dark</a>
            <a href="#" className={style === "streets" ? "on" : ""} onClick={(e) => { e.preventDefault(); setStyle("streets"); }}>Streets</a>
          </div>
          <label className="check small"><input type="checkbox" checked={showRoutes} onChange={(e) => setShowRoutes(e.target.checked)} /> Next stops</label>
          {fills.length > 0 && <label className="check small"><input type="checkbox" checked={showFills} onChange={(e) => setShowFills(e.target.checked)} /> Fuel ({fills.length})</label>}
        </div>
        {demo && gpsConnected && <div className="notice small"><b style={{ color: "var(--text)" }}>DEMO:</b> truck positions are simulated, not real trucks.</div>}
        {!gpsConnected && (
          <div className="notice small">
            <b style={{ color: "var(--text)" }}>No live GPS yet.</b> Truck pins appear here once a tracker feed is connected.
            {gpsConfigured ? " The feed endpoint is on — waiting for the first position." : " Set GPS_INGEST_TOKEN and point Traccar (or a tracker) at /api/gps/positions."}
            {" "}Each truck also needs its GPS device ID in Admin → Trucks.
          </div>
        )}
        {gpsConnected && (
          <div className="seg small">
            <a href="#" className={filter === "all" ? "on" : ""} onClick={(e) => { e.preventDefault(); setFilter("all"); }}>All {trucks.length}</a>
            <a href="#" className={filter === "moving" ? "on" : ""} onClick={(e) => { e.preventDefault(); setFilter("moving"); }}>Moving {counts.moving}</a>
            <a href="#" className={filter === "risk" ? "on" : ""} onClick={(e) => { e.preventDefault(); setFilter("risk"); }}>Late risk {counts.risk}</a>
            <a href="#" className={filter === "silent" ? "on" : ""} onClick={(e) => { e.preventDefault(); setFilter("silent"); }}>No signal {counts.silent}</a>
          </div>
        )}
        {fills.length > 0 && <button className="small" onClick={fitFills}>Zoom to this month&apos;s fills</button>}

        {sel && (
          <div className="panel" style={{ padding: 10, background: "rgba(79,155,255,.06)" }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <b>Truck {sel.unit_no}</b>
              <button className="small" onClick={() => { setSelected(null); setTrail([]); setReplay(null); setFollow(false); }}>Close</button>
            </div>
            <div className="small muted">{sel.drivers ?? "No driver assigned"}</div>
            {sel.load_id && <div className="small mt"><a href={`/dispatch/loads/${sel.load_id}`}>Load {sel.load_number}</a>{sel.stop_city ? ` → ${sel.stop_kind} ${sel.stop_city}, ${sel.stop_state}` : ""}{sel.stop_eta ? ` · ETA ${ct(sel.stop_eta)}` : ""}</div>}
            <div className="row mt small">
              <input type="date" value={day} max={todayCT()} onChange={(e) => { setDay(e.target.value); setReplay(null); }} aria-label="Day to show" />
              <label className="check"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow</label>
            </div>
            {trail.length > 1 ? (
              <div className="mt">
                <input type="range" min={0} max={trail.length - 1} value={replay ?? trail.length - 1} onChange={(e) => setReplay(Number(e.target.value))} aria-label="Replay the day" style={{ width: "100%" }} />
                <div className="small muted">{replay != null ? `${ct(trail[replay][0])} CT · ${trail[replay][3] ?? 0} mph` : `${trail.length} positions · drag to replay the day`}</div>
              </div>
            ) : <div className="small faint mt">No positions on this day.</div>}
          </div>
        )}

        <div className="nav-label" style={{ padding: "4px 0 0" }}>Trucks</div>
        {visible.length === 0 && <p className="muted small">{trucks.length === 0 ? "No active trucks." : "No trucks match."}</p>}
        {visible.map((t) => (
          <button key={t.id} className={`item ${t.id === selected ? "on" : ""}`} onClick={() => pick(t)} title={t.lat == null ? "No GPS position" : "Show on the map"}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <b>{t.unit_no}</b>
              <span className="small" style={{ color: st(t.state)[1] }}>● {st(t.state)[0]}{t.state === "moving" && t.speed_mph ? ` ${Math.round(t.speed_mph)} mph` : ""}</span>
            </div>
            <div className="small muted">{t.drivers ?? t.short_name}{t.load_number ? ` · ${t.load_number}` : ""}</div>
            {t.stop_city && (
              <div className="small" style={{ color: t.stop_risk === "late" ? "var(--neg)" : t.stop_risk === "at_risk" ? "#FF9B57" : "var(--muted)" }}>
                → {t.stop_city}, {t.stop_state}{t.stop_eta ? ` · ETA ${ct(t.stop_eta)}` : ""}{t.stop_risk === "late" ? " · late" : t.stop_risk === "at_risk" ? " · at risk" : ""}
              </div>
            )}
            <div className="small faint">{t.lat != null ? `seen ${ago(t.age_min)}` : t.gps_device_id ? "device set, no fix yet" : "no GPS device"}</div>
          </button>
        ))}
        <div className="small faint" style={{ marginTop: "auto" }}>
          {Object.entries(STATE).slice(0, 4).map(([k, [l, c]]) => <span key={k} style={{ marginRight: 8 }}><span style={{ color: c }}>●</span> {l}</span>)}
          <br />Red ring = will be late · dashed line = straight line to the next stop (not the road route)
        </div>
      </div>
    </div>
  );
}
