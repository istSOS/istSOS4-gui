// Copyright 2026 SUPSI
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
// GeoJSON CRS handling shared by the map and the forms; no Leaflet here.
// +towgs84 is the CH1903+ → WGS84 datum shift; without it points land ~160 m off.
const EPSG_2056 =
  '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs'
export const WGS84 = '+proj=longlat +datum=WGS84 +no_defs'

// proj4 source definitions for the non-WGS84 CRS we can reproject from.
// EPSG:4326 (WGS84) and EPSG:3857 (Web Mercator) are built into proj4, so an
// EPSG code not listed here is still passed straight to proj4 as a fallback.
const PROJ_DEFS: Record<string, string> = {
  'EPSG:2056': EPSG_2056,
}

// Extracts a normalized "EPSG:<code>" string from a GeoJSON named CRS, handling
// both "EPSG:2056" and "urn:ogc:def:crs:EPSG::2056" forms. Returns null when no
// usable name is present.
function normalizeCrsName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  // CRS84 / "WGS 84" aliases are equivalent to EPSG:4326.
  if (/CRS84|WGS\s*84/i.test(trimmed)) return 'EPSG:4326'
  const match =
    trimmed.match(/EPSG[^0-9]*(\d{3,6})/i) ?? trimmed.match(/(\d{3,6})\s*$/)
  return match ? `EPSG:${match[1]}` : null
}

// Resolves the proj4 source for a geometry, or null when its coordinates are
// already WGS84 lon/lat (no crs, or a crs that resolves to EPSG:4326).
export function resolveSourceProj(geom: {
  crs?: { properties?: { name?: string } }
}): string | null {
  const name = normalizeCrsName(geom?.crs?.properties?.name)
  if (!name || name === 'EPSG:4326') return null
  return PROJ_DEFS[name] ?? name
}
