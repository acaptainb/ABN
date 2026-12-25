"use client";

import * as React from "react";
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Badge } from "@/components/ui/badge";
import { MapPin, Check } from "lucide-react";
import { saveFacilityPin } from "./actions";
import { loadBasemapStyle, mapPixelRatio } from "@/lib/basemap";

maplibregl.setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());

export type FacilityRow = {
  id: number;
  name: string;
  address: string | null;
  city: string;
  state: string;
  zip: string | null;
  lat: number | null;
  lon: number | null;
  radius_mi: number;
  located_by: string | null;
  confirmed: boolean;
  notes: string | null;
  stop_count: number;
};

export function FacilityPinClient({
  rows,
  initialId,
  canEdit,
}: {
  rows: FacilityRow[];
  initialId?: number;
  canEdit: boolean;
}) {
  const [filter, setFilter] = useState<"all" | "unconfirmed">("all");
  const visible = React.useMemo(
    () => (filter === "unconfirmed" ? rows.filter((r) => !r.confirmed || r.lat == null) : rows),
    [rows, filter],
  );
  const [selectedId, setSelectedId] = useState<number | null>(
    () => initialId ?? rows.find((r) => !r.confirmed || r.lat == null)?.id ?? rows[0]?.id ?? null,
  );
  const sel = rows.find((r) => r.id === selectedId) ?? rows[0] ?? null;

  const [lat, setLat] = useState<string>(() => (sel?.lat != null ? sel.lat.toFixed(6) : "41.878114"));
  const [lon, setLon] = useState<string>(() => (sel?.lon != null ? sel.lon.toFixed(6) : "-87.629798"));

  function selectFacility(r: FacilityRow) {
    setSelectedId(r.id);
    setLat(r.lat != null ? r.lat.toFixed(6) : "41.878114");
    setLon(r.lon != null ? r.lon.toFixed(6) : "-87.629798");
  }

  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const [mapReady, setMapReady] = useState(0);

  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    let cancelled = false;
    const initLat = Number(lat) || 41.8781;
    const initLon = Number(lon) || -87.6298;
    void loadBasemapStyle("dark").then((basemap) => {
      if (cancelled || !mapEl.current || mapRef.current) return;
      const map = new maplibregl.Map({
        container: mapEl.current,
        style: basemap,
        center: [initLon, initLat],
        zoom: sel?.lat != null ? 13 : 4,
        pixelRatio: mapPixelRatio(),
      });
      map.addControl(new maplibregl.NavigationControl(), "top-right");

      const marker = new maplibregl.Marker({ color: "#10b981", draggable: canEdit })
        .setLngLat([initLon, initLat])
        .addTo(map);

      marker.on("dragend", () => {
        const p = marker.getLngLat();
        setLat(p.lat.toFixed(6));
        setLon(p.lng.toFixed(6));
      });

      map.on("click", (e: maplibregl.MapMouseEvent) => {
        if (!canEdit) return;
        marker.setLngLat(e.lngLat);
        setLat(e.lngLat.lat.toFixed(6));
        setLon(e.lngLat.lng.toFixed(6));
      });

      mapRef.current = map;
      markerRef.current = marker;
      setMapReady((n) => n + 1);
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    const nLat = Number(lat);
    const nLon = Number(lon);
    if (!map || !marker || !Number.isFinite(nLat) || !Number.isFinite(nLon)) return;
    marker.setLngLat([nLon, nLat]);
    map.easeTo({ center: [nLon, nLat], zoom: sel?.lat != null ? 13 : 5, duration: 400 });
  }, [lat, lon, sel?.id, sel?.lat, mapReady]);

  return (
    <div className="grid g-wide" style={{ gridTemplateColumns: "minmax(260px, 340px) minmax(0, 1fr)" }}>
      <div className="panel space-y-2.5" style={{ maxHeight: 620, overflowY: "auto" }}>
        <div className="seg small">
          <button type="button" className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
            All ({rows.length})
          </button>
          <button type="button" className={filter === "unconfirmed" ? "on" : ""} onClick={() => setFilter("unconfirmed")}>
            Needs pin ({rows.filter((r) => !r.confirmed || r.lat == null).length})
          </button>
        </div>

        {visible.length === 0 ? (
          <div className="text-xs text-zinc-400 py-4">No facilities match this filter.</div>
        ) : (
          <div className="divide-y divide-[#27272A]">
            {visible.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => selectFacility(r)}
                className={`block w-full text-left px-2.5 py-2 transition-colors rounded ${
                  sel?.id === r.id ? "bg-[#18181B]" : "hover:bg-[#141418]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-zinc-100">{r.name}</span>
                  {r.confirmed ? (
                    <Badge variant="emerald">confirmed</Badge>
                  ) : r.lat != null ? (
                    <Badge variant="amber">{r.located_by ?? "auto"}</Badge>
                  ) : (
                    <Badge variant="rose">no pin</Badge>
                  )}
                </div>
                <div className="text-[11px] text-zinc-400 truncate">
                  {r.city}, {r.state} · <span className="font-mono">{r.stop_count} stops</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="stack">
        <div className="panel p-0 overflow-hidden">
          <div ref={mapEl} style={{ width: "100%", height: 360 }} />
        </div>

        {sel && (
          <div className="panel">
            <div className="panel-head">
              <div>
                <h2 className="flex items-center gap-1.5">
                  <MapPin className="h-4 w-4 text-emerald-400" />
                  {sel.name}
                </h2>
                <p className="small muted">
                  {[sel.address, `${sel.city}, ${sel.state}`, sel.zip].filter(Boolean).join(" · ")}
                </p>
              </div>
              {canEdit && <span className="text-xs text-zinc-400">Click or drag map pin to reposition</span>}
            </div>

            <form action={saveFacilityPin} className="form mt">
              <input type="hidden" name="id" value={sel.id} />
              <div className="field">
                <label htmlFor="flat">Latitude</label>
                <input id="flat" name="lat" value={lat} onChange={(e) => setLat(e.target.value)} className="font-mono" required readOnly={!canEdit} />
              </div>
              <div className="field">
                <label htmlFor="flon">Longitude</label>
                <input id="flon" name="lon" value={lon} onChange={(e) => setLon(e.target.value)} className="font-mono" required readOnly={!canEdit} />
              </div>
              <div className="field">
                <label htmlFor="frad">Geofence radius (miles)</label>
                <input
                  id="frad"
                  name="radius_mi"
                  type="number"
                  step="0.05"
                  min="0.05"
                  max="5"
                  defaultValue={sel.radius_mi ?? 0.5}
                  key={`rad-${sel.id}`}
                  readOnly={!canEdit}
                />
              </div>
              <div className="field">
                <label className="check" style={{ marginTop: 22 }}>
                  <input type="checkbox" name="confirmed" defaultChecked={sel.confirmed} key={`conf-${sel.id}`} disabled={!canEdit} />
                  Pin verified (lock geofence)
                </label>
              </div>
              <div className="field full">
                <label htmlFor="fnotes">Dock hours / check-in notes</label>
                <input
                  id="fnotes"
                  name="notes"
                  defaultValue={sel.notes ?? ""}
                  key={`notes-${sel.id}`}
                  placeholder="Gate code, lumpers, overnight parking, appointment rules…"
                  readOnly={!canEdit}
                />
              </div>
              {canEdit && (
                <div className="full flex items-center gap-2">
                  <button type="submit" name="confirm" value="1" className="primary inline-flex items-center gap-1.5">
                    <Check className="h-3.5 w-3.5" /> Save &amp; confirm pin
                  </button>
                </div>
              )}
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
