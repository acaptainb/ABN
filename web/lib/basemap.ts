import * as maplibregl from "maplibre-gl";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { Protocol } from "pmtiles";
import { chooseBasemap } from "./map-range";

export type BasemapKind = "dark" | "streets";

const OPENFREEMAP: Record<BasemapKind, string> = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  streets: "https://tiles.openfreemap.org/styles/liberty",
};

const ATTRIBUTION =
  '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>';

let protocolReady = false;
let statusWait: Promise<boolean> | null = null;

function ensureProtocol() {
  if (protocolReady) return;
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", protocol.tile);
  protocolReady = true;
}

/** Cap at 2 so a Retina/M-series display stays sharp without a 3× framebuffer. */
export function mapPixelRatio(): number {
  if (typeof window === "undefined") return 1;
  return Math.min(window.devicePixelRatio || 1, 2);
}

function localReady(): Promise<boolean> {
  if (!statusWait) {
    statusWait = fetch("/api/map/status")
      .then((r) => (r.ok ? r.json() : { local: false }))
      .then((j: { local?: boolean }) => Boolean(j.local))
      .catch(() => false);
  }
  return statusWait;
}

function localStyle(kind: BasemapKind): maplibregl.StyleSpecification {
  const origin = window.location.origin;
  const flavor = kind === "dark" ? "dark" : "light";
  const sprite = kind === "dark" ? "dark" : "light";
  return {
    version: 8,
    glyphs: `${origin}/api/map/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}/api/map/sprites/${sprite}`,
    sources: {
      protomaps: {
        type: "vector",
        url: `pmtiles://${origin}/api/map/file`,
        attribution: ATTRIBUTION,
      },
    },
    layers: layers("protomaps", namedFlavor(flavor), { lang: "en" }) as maplibregl.LayerSpecification[],
  };
}

/** Shared by the fleet map and the facility pin map. Falls back to OpenFreeMap with no error screen. */
export async function loadBasemapStyle(kind: BasemapKind): Promise<string | maplibregl.StyleSpecification> {
  try {
    const local = chooseBasemap(await localReady()) === "local";
    if (!local) return OPENFREEMAP[kind];
    ensureProtocol();
    return localStyle(kind);
  } catch {
    return OPENFREEMAP[kind];
  }
}
