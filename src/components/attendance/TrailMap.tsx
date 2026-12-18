import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, MapPin, Route, Ruler, Loader2 } from 'lucide-react';
import 'leaflet/dist/leaflet.css';

/** Leaflet tile config. The tile host must be allowed by the CSP img-src in
 * server/src/csp.ts and deploy/Caddyfile (map tile requests are <img> loads). */
export const TRAIL_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const TRAIL_TILE_OPTIONS = {
  maxZoom: 19,
  // The app-wide Referrer-Policy is no-referrer. OpenStreetMap now rejects tile
  // requests that omit Referer, so this layer opts back in for its own images —
  // the browser sends only our origin, never a page path or query string.
  referrerPolicy: 'strict-origin-when-cross-origin',
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
} as const;

/** One duty-location ping as returned by GET /api/pings. */
export interface TrailPing {
  id: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  address: string | null;
  captured_at: string;
  address_provider?: string | null;
  address_score?: number | null;
  address_attribution?: string | null;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });

/** Great-circle distance in km between two coordinate pairs. */
const haversineKm = (a: TrailPing, b: TrailPing): number => {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

export interface TrailStats {
  points: number;
  distanceKm: number;
  firstTime: string;
  lastTime: string;
  avgAccuracy: number | null;
}

export const computeTrailStats = (pings: TrailPing[]): TrailStats => {
  const sorted = [...pings].sort(
    (a, b) => new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime(),
  );
  let distanceKm = 0;
  for (let i = 1; i < sorted.length; i += 1) distanceKm += haversineKm(sorted[i - 1], sorted[i]);
  const accuracies = sorted
    .map((p) => p.accuracy)
    .filter((a): a is number => a != null && Number.isFinite(a) && a > 0);
  return {
    points: sorted.length,
    distanceKm,
    firstTime: sorted.length ? fmtTime(sorted[0].captured_at) : '',
    lastTime: sorted.length ? fmtTime(sorted[sorted.length - 1].captured_at) : '',
    avgAccuracy: accuracies.length
      ? Math.round(accuracies.reduce((sum, a) => sum + a, 0) / accuracies.length)
      : null,
  };
};

interface TrailMapProps {
  pings: TrailPing[];
}

/**
 * All of a day's duty pings on one map: numbered markers in time order,
 * a connecting route, and an accuracy halo around each fix. Leaflet is
 * imported lazily so the list screen does not pay for the map up front.
 */
export const TrailMap: React.FC<TrailMapProps> = ({ pings }) => {
  const mapRef = useRef<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);
  const [tilesFailed, setTilesFailed] = useState(false);
  const stats = useMemo(() => computeTrailStats(pings), [pings]);

  const ordered = useMemo(
    () =>
      [...pings].sort(
        (a, b) => new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime(),
      ),
    [pings],
  );

  useEffect(() => {
    if (!ordered.length) return;
    const el = mapRef.current;
    if (!el) return;

    // Leaflet needs a real layout engine; jsdom (vitest) has none.
    const isJsdom = /jsdom/i.test(navigator.userAgent);
    const isTestMode = (import.meta as any)?.env?.MODE === 'test';
    if (isJsdom || isTestMode) return;

    let disposed = false;
    let map: import('leaflet').Map | null = null;

    const init = async () => {
      const L = await import('leaflet');
      if (disposed || !mapRef.current) return;

      // A previous StrictMode pass may have left a container id behind.
      if ((mapRef.current as any)._leaflet_id) {
        mapRef.current.innerHTML = '';
        delete (mapRef.current as any)._leaflet_id;
      }

      map = L.map(mapRef.current, {
        zoomControl: true,
        attributionControl: true,
        preferCanvas: true,
      });

      const tiles = L.tileLayer(TRAIL_TILE_URL, TRAIL_TILE_OPTIONS).addTo(map);
      tiles.on('tileerror', () => setTilesFailed(true));

      const latlngs = ordered.map((p) => [p.latitude, p.longitude] as [number, number]);

      if (latlngs.length > 1) {
        L.polyline(latlngs, {
          color: '#ffffff',
          weight: 7,
          opacity: 0.9,
          lineJoin: 'round',
        }).addTo(map);
        L.polyline(latlngs, {
          color: '#0284c7',
          weight: 3,
          opacity: 0.9,
          lineJoin: 'round',
        }).addTo(map);
      }

      ordered.forEach((ping, index) => {
        const isFirst = index === 0;
        const isLast = index === ordered.length - 1;
        const color = isFirst ? '#16a34a' : isLast ? '#0284c7' : '#f59e0b';

        if (ping.accuracy && ping.accuracy > 0) {
          L.circle([ping.latitude, ping.longitude], {
            radius: ping.accuracy,
            color,
            weight: 1,
            opacity: 0.5,
            fillColor: color,
            fillOpacity: 0.08,
          }).addTo(map as import('leaflet').Map);
        }

        const icon = L.divIcon({
          className: 'trail-pin',
          html: `<div style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:9999px;background:${color};border:2px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.35);color:#fff;font:700 10px/1 ui-sans-serif,system-ui,sans-serif;">${index + 1}</div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
          popupAnchor: [0, -12],
        });

        const address = ping.address
          ? escapeHtml(ping.address)
          : `${ping.latitude.toFixed(5)}, ${ping.longitude.toFixed(5)}`;
        const accuracy =
          ping.accuracy != null ? ` &middot; &plusmn;${Math.round(ping.accuracy)}m` : '';
        const mapUrl = `https://www.google.com/maps/search/?api=1&query=${ping.latitude},${ping.longitude}`;

        L.marker([ping.latitude, ping.longitude], { icon })
          .addTo(map as import('leaflet').Map)
          .bindPopup(
            `<div style="font:500 12px/1.45 ui-sans-serif,system-ui,sans-serif;color:#0f172a;min-width:180px;max-width:240px;">
               <div style="font-weight:700;margin-bottom:2px;">${fmtTime(ping.captured_at)}${accuracy}</div>
               <div style="margin-bottom:6px;">${address}</div>
               <div style="font-size:10px;color:#64748b;margin-bottom:6px;">${ping.latitude.toFixed(5)}, ${ping.longitude.toFixed(5)}</div>
               <a href="${mapUrl}" target="_blank" rel="noreferrer" style="font-weight:700;color:#0284c7;text-decoration:none;">Open in Google Maps &rarr;</a>
             </div>`,
            { closeButton: true, autoPan: true },
          );
      });

      if (latlngs.length === 1) {
        map.setView(latlngs[0], 17);
      } else {
        map.fitBounds(L.latLngBounds(latlngs), { padding: [44, 44], maxZoom: 17 });
      }

      L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
      setReady(true);
      // The card may animate open; let Leaflet measure the final box.
      window.setTimeout(() => map?.invalidateSize(), 80);
    };

    void init();

    return () => {
      disposed = true;
      if (map) {
        map.remove();
        map = null;
      }
    };
  }, [ordered]);

  if (!pings.length) return null;

  return (
    <div className="border-b border-slate-100 bg-white">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 sm:px-5">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          <Route size={12} className="text-primary" />
          {stats.points} {stats.points === 1 ? 'point' : 'points'}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          <Ruler size={12} className="text-slate-400" />
          {stats.distanceKm < 1
            ? `${Math.round(stats.distanceKm * 1000)} m`
            : `${stats.distanceKm.toFixed(1)} km`}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          <Clock size={12} className="text-slate-400" />
          {stats.firstTime}–{stats.lastTime}
        </span>
        {stats.avgAccuracy != null && (
          <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <MapPin size={12} />
            avg ±{stats.avgAccuracy}m
          </span>
        )}
      </div>

      <div className="relative">
        <div ref={mapRef} className="h-56 w-full sm:h-72" aria-label="Map of all duty location pings" />
        {!ready && !/jsdom/i.test(navigator.userAgent) && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-50 text-slate-400">
            <Loader2 size={16} className="animate-spin" />
            <span className="text-xs font-semibold uppercase tracking-widest">Loading map…</span>
          </div>
        )}
        {tilesFailed && (
          <p className="absolute bottom-2 right-2 max-w-[calc(100%-1rem)] rounded-lg bg-white/95 px-2.5 py-1 text-[10px] font-semibold leading-snug text-amber-600 shadow">
            Some map tiles didn’t load — check your connection
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 px-4 py-2 sm:px-5">
        <span className="inline-flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Start
        </span>
        <span className="inline-flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> In between
        </span>
        <span className="inline-flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
          <span className="h-2.5 w-2.5 rounded-full bg-sky-600" /> Latest
        </span>
        <span className="ml-auto hidden text-[9px] font-medium text-slate-300 sm:inline">Select a pin for details</span>
      </div>
    </div>
  );
};

export default TrailMap;
