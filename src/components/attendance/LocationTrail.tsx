
import React, { useState, useEffect } from 'react';
import { MapPin, Navigation, Route, Loader2, Clock, ExternalLink } from 'lucide-react';
import { api } from '../../services/api';
import TrailMap from './TrailMap';

interface Ping {
  id: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  address: string | null;
  captured_at: string;
  /** Which geocoder produced the label (for attribution + provenance). */
  address_provider?: string | null;
  /** 0..10 certainty of the stored label; <8 is upgraded in the background. */
  address_score?: number | null;
  /** Human-readable attribution string for the label source. */
  address_attribution?: string | null;
}

const PROVIDER_LABEL: Record<string, string> = {
  arcgis: 'Esri / HERE',
  photon: 'OpenStreetMap',
  nominatim: 'OpenStreetMap',
  bigdatacloud: 'BigDataCloud',
  neighbour: 'nearby fix',
  cache: 'cached',
};

interface LocationTrailProps {
  employeeId: string;
  date: string;
  /** Optional label shown in the header (defaults to "Duty location trail"). */
  title?: string;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * Duty location trail — chronological 15-minute pings for one employee-day.
 * Rendered as a vertical timeline so admins can follow the day at a glance.
 */
export const LocationTrail: React.FC<LocationTrailProps> = ({ employeeId, date: dateProp, title }) => {
  // Consolidated audit rows can carry a full ISO timestamp as 'date'
  // (DATE columns serialize shifted by timezone). Normalize to the LOCAL
  // calendar day so the API day-filter matches what the user sees.
  const date = dateProp
    ? (/^\d{4}-\d{2}-\d{2}$/.test(dateProp) ? dateProp : new Date(dateProp).toLocaleDateString('en-CA'))
    : '';
  const [pings, setPings] = useState<Ping[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    setPings(null);
    setError(null);
    api
      .get<{ data: Ping[] }>(
        `/api/pings?employeeId=${encodeURIComponent(employeeId)}&date=${encodeURIComponent(date)}`
      )
      .then(({ data }) => { if (mounted) setPings(data ?? []); })
      .catch((e) => { if (mounted) setError(e?.message || 'Failed to load trail'); });
    return () => { mounted = false; };
  }, [employeeId, date]);

  // Distinct label sources on screen, for the attribution footer. Keeping this
  // visible is required by the OSM/Esri terms and also tells an admin whether a
  // place name came from a landmark lookup or a cached neighbouring fix.
  const attributions = Array.from(
    new Set(
      (pings ?? [])
        .filter((ping) => ping.address && ping.address_attribution)
        .map((ping) => ping.address_attribution as string),
    ),
  );

  return (
    <div className="rounded-2xl border border-slate-100 bg-slate-50/60 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-slate-100 bg-white px-4 py-3 sm:px-5 sm:py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="p-2 bg-primary/10 rounded-xl">
            <Route size={16} className="text-primary" />
          </div>
          <div>
            <p className="text-xs font-bold leading-snug text-slate-800 tracking-tight">{title || 'Duty location trail'}</p>
            <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
              15-minute GPS pings while on duty
            </p>
          </div>
        </div>
        {pings && (
          <span className="shrink-0 rounded-full bg-primary/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-primary">
            {pings.length} {pings.length === 1 ? 'point' : 'points'}
          </span>
        )}
      </div>

      {!error && pings !== null && pings.length > 0 && <TrailMap pings={pings} />}

      <div className="max-h-72 overflow-y-auto px-4 py-4 sm:px-5">
        {error && (
          <p className="text-xs font-semibold text-rose-500 py-3 text-center">{error}</p>
        )}
        {!error && pings === null && (
          <div className="flex items-center justify-center py-6 gap-2 text-slate-400">
            <Loader2 size={16} className="animate-spin" />
            <span className="text-xs font-semibold uppercase tracking-widest">Loading trail…</span>
          </div>
        )}
        {!error && pings !== null && pings.length === 0 && (
          <div className="flex items-center justify-center py-6 gap-2 text-slate-400">
            <MapPin size={15} />
            <span className="text-xs font-semibold">No location pings recorded for this day</span>
          </div>
        )}
        {!error && pings !== null && pings.length > 0 && (
          <ol className="relative border-l-2 border-primary/20 ml-3 space-y-3.5">
            {pings.map((p, i) => (
              <li key={p.id} className="ml-5 relative">
                <span
                  className={`absolute -left-[27px] top-1 w-3.5 h-3.5 rounded-full border-2 border-white shadow ${
                    i === pings.length - 1 ? 'bg-primary' : 'bg-amber-400'
                  }`}
                />
                <div className="bg-white rounded-xl px-4 py-2.5 border border-slate-100 shadow-sm">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {i === 0 ? (
                        <Navigation size={13} className="text-slate-400 flex-shrink-0" />
                      ) : (
                        <Clock size={13} className="text-slate-300 flex-shrink-0" />
                      )}
                      <span className="text-sm font-bold text-slate-800 tabular-nums">{fmtTime(p.captured_at)}</span>
                      {p.accuracy != null && (
                        <span
                          className={`flex-shrink-0 text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                            p.accuracy <= 30
                              ? 'bg-emerald-50 text-emerald-600'
                              : p.accuracy <= 100
                              ? 'bg-amber-50 text-amber-600'
                              : 'bg-rose-50 text-rose-500'
                          }`}
                        >
                          ±{Math.round(p.accuracy)}m
                        </span>
                      )}
                    </div>
                    <a
                      href={`https://www.google.com/maps?q=${p.latitude},${p.longitude}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open ping location in Google Maps"
                      title={`${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`}
                      className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-primary/5 hover:text-primary"
                    >
                      <ExternalLink size={13} />
                    </a>
                  </div>
                  <p className="mt-1.5 text-xs font-semibold text-slate-700 leading-snug flex items-start gap-1.5">
                    <MapPin size={12} className="text-primary flex-shrink-0 mt-0.5" />
                    <span className="min-w-0">{p.address || `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`}</span>
                  </p>
                  <p className="mt-1 text-[10px] font-medium tabular-nums tracking-wide text-slate-400">
                    {p.latitude.toFixed(5)}, {p.longitude.toFixed(5)}
                  </p>
                  {p.address && p.address_provider && PROVIDER_LABEL[p.address_provider] && (
                    <p className="mt-1 text-[8px] font-semibold uppercase tracking-wider text-slate-300">
                      {PROVIDER_LABEL[p.address_provider]}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      {attributions.length > 0 && (
        <p className="border-t border-slate-100 bg-white px-4 py-2 text-[9px] font-medium leading-relaxed text-slate-400 break-words sm:px-5">
          Place names: {attributions.join(' · ')}
        </p>
      )}
    </div>
  );
};

export default LocationTrail;
