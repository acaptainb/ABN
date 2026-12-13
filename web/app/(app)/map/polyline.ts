/**
 * Valhalla uses Google Encoded Polyline with precision 6 (1e6).
 * GeoJSON expects [lon, lat] coordinate pairs.
 */

export function decodePolyline6(encoded: string): [number, number][] {
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    coords.push([lon / 1e6, lat / 1e6]);
  }
  return coords;
}

function encodeSigned(v: number): string {
  let s = v < 0 ? ~(v << 1) : v << 1;
  let out = "";
  while (s >= 0x20) {
    out += String.fromCharCode((0x20 | (s & 0x1f)) + 63);
    s >>= 5;
  }
  out += String.fromCharCode(s + 63);
  return out;
}

export function encodePolyline6(coords: [number, number][]): string {
  let prevLat = 0;
  let prevLon = 0;
  let out = "";
  for (const [lon, lat] of coords) {
    const ilat = Math.round(lat * 1e6);
    const ilon = Math.round(lon * 1e6);
    out += encodeSigned(ilat - prevLat) + encodeSigned(ilon - prevLon);
    prevLat = ilat;
    prevLon = ilon;
  }
  return out;
}

export function parseRoutePolyline(raw: string | null | undefined): [number, number][] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        return arr.filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      }
    } catch {
      return [];
    }
  }
  return decodePolyline6(trimmed);
}
