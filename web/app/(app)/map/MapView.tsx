"use client";
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

// MapLibre v6 runs map rendering work in a web worker; let the bundler emit it as an asset.
maplibregl.setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());

type Truck = { id: number; unit_no: string; short_name: string; net_cents: number | null; gps_device_id: string | null; lat: number | null; lon: number | null; ts: string | null; speed_mph: number | null };
type Fill = { id: number; lat: number; lon: number; unit_no: string | null; ts: string; merchant: string | null; gallons: number | null; amount_cents: number; product: string; flagged: boolean };

// Free, key-less vector tiles from OpenStreetMap data (OpenFreeMap). Flat 2D map.
const STYLES = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  streets: "https://tiles.openfreemap.org/styles/liberty",
};
const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export function MapView({ trucks, fills, gpsConnected, gpsConfigured, height }: { trucks: Truck[]; fills: Fill[]; gpsConnected: boolean; gpsConfigured: boolean; height?: number }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [style, setStyle] = useState<keyof typeof STYLES>("streets");
  const [showFills, setShowFills] = useState(true);
  const [ready, setReady] = useState(0);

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
    m.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false }), "top-right");
    m.on("load", () => setReady((n) => n + 1));
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, [style]);

  // Data layers
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const truckFc: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: trucks.filter((t) => t.lat != null).map((t) => ({
        type: "Feature", geometry: { type: "Point", coordinates: [Number(t.lon), Number(t.lat)] },
        properties: { unit: t.unit_no, co: t.short_name, net: t.net_cents ?? 0, ts: t.ts, speed: t.speed_mph },
      })),
    };
    const fillFc: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: fills.map((x) => ({
        type: "Feature", geometry: { type: "Point", coordinates: [Number(x.lon), Number(x.lat)] },
        properties: { unit: x.unit_no ?? "unassigned", ts: x.ts, merchant: x.merchant ?? "", gallons: x.gallons, amount: x.amount_cents, product: x.product, flagged: x.flagged },
      })),
    };
    const setSrc = (id: string, data: GeoJSON.FeatureCollection) => {
      const s = m.getSource(id) as maplibregl.GeoJSONSource | undefined;
      if (s) s.setData(data); else m.addSource(id, { type: "geojson", data });
    };
    setSrc("fills", fillFc);
    setSrc("trucks", truckFc);
    if (!m.getLayer("fills")) {
      m.addLayer({ id: "fills", type: "circle", source: "fills", paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3, 10, 7],
        "circle-color": ["case", ["get", "flagged"], "#FF9B57", "#4F9BFF"],
        "circle-opacity": 0.75, "circle-stroke-width": 1, "circle-stroke-color": "#060C18",
      } });
    }
    if (!m.getLayer("trucks")) {
      m.addLayer({ id: "trucks", type: "circle", source: "trucks", paint: {
        "circle-radius": 9,
        "circle-color": ["case", ["<", ["get", "net"], 0], "#FF9B57", "#44D98E"],
        "circle-stroke-width": 2, "circle-stroke-color": "#ffffff",
      } });
      m.addLayer({ id: "truck-labels", type: "symbol", source: "trucks", layout: {
        "text-field": ["get", "unit"], "text-offset": [0, 1.4], "text-size": 12, "text-font": ["Noto Sans Bold"],
      }, paint: { "text-color": "#ffffff", "text-halo-color": "#060C18", "text-halo-width": 1.5 } });
      const popup = (layer: string, html: (p: Record<string, unknown>) => string) => {
        m.on("click", layer, (e) => {
          const f = e.features?.[0];
          if (!f) return;
          new maplibregl.Popup({ offset: 10 }).setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number]).setHTML(html(f.properties!)).addTo(m);
        });
        m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
      };
      popup("trucks", (p) => `<b>Truck ${esc(String(p.unit))}</b> · ${esc(String(p.co))}<br/>Month net: ${usd(Number(p.net))}<br/><span style="color:#8a9bbd">Last fix ${p.ts ? new Date(String(p.ts)).toLocaleString() : "—"}${p.speed ? ` · ${p.speed} mph` : ""}</span>`);
      popup("fills", (p) => `<b>${esc(String(p.unit))}</b> · ${esc(String(p.merchant))}<br/>${p.gallons ?? "—"} gal ${esc(String(p.product))} · ${usd(Number(p.amount))}<br/><span style="color:#8a9bbd">${new Date(String(p.ts)).toLocaleString()}</span>${p.flagged ? '<br/><b style="color:#FF9B57">Flagged</b>' : ""}`);
    }
    m.setLayoutProperty("fills", "visibility", showFills ? "visible" : "none");
  }, [ready, trucks, fills, showFills]);

  const flyTo = (t: Truck) => {
    if (t.lat == null || !map.current) return;
    map.current.flyTo({ center: [Number(t.lon), Number(t.lat)], zoom: 13 });
  };
  const fitFills = () => {
    if (!map.current || fills.length === 0) return;
    const b = new maplibregl.LngLatBounds();
    fills.forEach((x) => b.extend([Number(x.lon), Number(x.lat)]));
    map.current.fitBounds(b, { padding: 60, maxZoom: 12 });
  };

  return (
    <div className="map-page" style={height ? { height, minHeight: height } : undefined}>
      <div ref={el} className="map-canvas" />
      <div className="map-side">
        <div className="row">
          <div className="seg">
            <a href="#" className={style === "dark" ? "on" : ""} onClick={(e) => { e.preventDefault(); setStyle("dark"); }}>Dark</a>
            <a href="#" className={style === "streets" ? "on" : ""} onClick={(e) => { e.preventDefault(); setStyle("streets"); }}>Streets</a>
          </div>
          <label className="check small"><input type="checkbox" checked={showFills} onChange={(e) => setShowFills(e.target.checked)} /> Fuel fills ({fills.length})</label>
        </div>
        {!gpsConnected && (
          <div className="notice small">
            <b style={{ color: "var(--text)" }}>No live GPS yet.</b> Truck pins appear here once a tracker feed is connected.
            {gpsConfigured ? " The feed endpoint is on — waiting for the first position." : " Set GPS_INGEST_TOKEN and point Traccar (or a tracker) at /api/gps/positions."}
            {" "}Each truck also needs its GPS device ID in Admin → Trucks.
          </div>
        )}
        {fills.length > 0 && <button className="small" onClick={fitFills}>Zoom to this month&apos;s fills</button>}
        <div className="nav-label" style={{ padding: "4px 0 0" }}>Trucks</div>
        {trucks.length === 0 && <p className="muted small">No active trucks.</p>}
        {trucks.map((t) => (
          <button key={t.id} className="item" onClick={() => flyTo(t)} disabled={t.lat == null} title={t.lat == null ? "No GPS position" : "Zoom to truck"}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <b>{t.unit_no}</b>
              <span className={`small ${(t.net_cents ?? 0) < 0 ? "neg" : "pos"}`}>{t.net_cents != null ? usd(t.net_cents) : "—"}</span>
            </div>
            <div className="small muted">{t.short_name} · {t.lat != null ? `seen ${new Date(t.ts!).toLocaleString()}` : t.gps_device_id ? "device set, no fix yet" : "no GPS device"}</div>
          </button>
        ))}
        <div className="small faint" style={{ marginTop: "auto" }}>
          Pins: <span className="pos">●</span> profitable · <span className="neg">●</span> losing this month · fills <span style={{ color: "var(--accent)" }}>●</span> / flagged <span className="neg">●</span>
        </div>
      </div>
    </div>
  );
}
