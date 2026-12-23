import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { STORE_CODES } from "../lib/bulkCountSheet";
import { todayISO } from "../lib/calc";
import { countNight } from "../lib/countDraft";
import { REASON_TEXT, partName } from "../lib/needsAction";
import { clock } from "../lib/prepList";
import { BULK_MADE_AT } from "../lib/prepTracks";
import { canonicalStoreId } from "../lib/purchaseContract";
import { errorText } from "../lib/useSave";
import { DEFAULT_TIMEZONE } from "../lib/zoneCount";
import { PrintableCountSheet } from "./BulkCountSheet";
import { alt, card, go } from "./BulkPrepSheetNew";
import { storeName } from "./BulkSupply";
import { CountMissed } from "./CountMissed";
import { ZoneLayoutForm } from "./EveningZoneCount";
import { NightCount } from "./NightCount";
import { StaffPrepCountReview } from "./StaffPrepCounts";

// The nightly count for managers (Jeff 2026-12-22, step 3 of the new screens): the closers' new screen in place of the
// old one, with who counted each part first, so a manager doesn't count what a closer already has.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
export const shift = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

export function NightCountPage({ rid, initialDay, drafts, now }) {
  const tonight = countNight(DEFAULT_TIMEZONE, now?.() || new Date()), store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid];
  // A prep day's count is the night before it; a day still to come opens on tonight.
  const [night, setNight] = useState(() => { const n = initialDay ? shift(initialDay, -1) : tonight; return n > tonight ? tonight : n; }), [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [view, setView] = useState(null);
  const refresh = () => setEpoch(n => n + 1);
  useEffect(() => {
    let live = true; setData(null); setError("");
    Promise.resolve().then(() => api.nightCountStatus(rid, night)).then(d => { if (d?.store_id !== store || d.night !== night || !Array.isArray(d.flows)) throw new Error("That answer was for another store or night."); if (live) setData(d); }).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, store, night, epoch]);
  if (view === "count") return <div className="space-y-4" data-testid="night-count-page"><button type="button" className={alt} onClick={() => { setView(null); refresh(); }}>Back to who counted</button><NightCount rid={rid} manager now={now} /></div>;
  if (view?.missed) return <CountMissed rid={rid} eventId={view.missed} maker={maker ? storeName(maker) : null} now={now} onClose={() => { setView(null); refresh(); }} />;
  const flows = (data?.flows || []).filter(f => f.status === "submitted" || f.items_in_scope !== 0), left = flows.filter(f => f.status !== "submitted"), here = night === tonight;
  return <div className="space-y-4" data-testid="night-count-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Nightly count</h1><p className="text-base text-jm-ink-2">Prepped food, counted at close. Tomorrow's prep comes from it.</p></div>
      <button type="button" className={alt} onClick={refresh}>Refresh</button></div>
    <section className={card + " p-5"} aria-label="Who counted"><div className="flex flex-wrap justify-between items-center gap-3"><h2 className={h2}>{here ? "Tonight" : dayText(night)}</h2>
        <span className="flex flex-wrap gap-2"><button type="button" className={alt} onClick={() => setNight(shift(night, -1))}>Night before</button>{!here && <button type="button" className={alt} onClick={() => setNight(shift(night, 1))}>Next night</button>}</span></div>
      {error ? <div role="alert" className={`${bad} mt-3 flex flex-wrap justify-between items-center gap-3`}><span>Couldn't read who counted: {error}</span><button type="button" className={alt} onClick={refresh}>Try again</button></div> : !data ? <p role="status" className="mt-2">Loading…</p> : <>
        <p className={`text-lg font-semibold ${left.length ? "text-jm-warn" : "text-jm-ok"}`}>{!flows.length ? "Nothing is planned to count here." : left.length ? `Not counted${here ? " yet" : ""}: ${left.map(f => partName(f.track)).join(", ")}` : "Every part is counted."}</p>
        {flows.map(f => { const missed = f.count?.not_counted || []; return <div key={f.track} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3 text-base" data-testid={`night-${f.track}`}><span><b className="block text-lg text-jm-ink-strong">{partName(f.track)}</b>
          {f.count ? `${f.count.counted_by}, ${clock(f.count.performed_at)}. ${f.count.lines} counted${f.count.corrected ? ", then corrected" : ""}.` : `${f.items_in_scope ?? "Some"} ${f.items_in_scope === 1 ? "item" : "items"} to count.`}
          {missed.map(m => <span key={m.product_id || m.name} className="block text-jm-warn font-semibold">{m.name} {REASON_TEXT[m.reason] || "wasn't counted"}.</span>)}</span>
          {!!missed.length && night === shift(todayISO(), -1) && f.count.event_id && <button type="button" className={alt} onClick={() => setView({ missed: f.count.event_id })}>Count what was missed</button>}</div>; })}
        {here && !!flows.length && <button type="button" className={`${left.length ? go : alt} mt-4`} onClick={() => setView("count")}>{left.length ? "Count now" : "Count again"}</button>}</>}</section>
    <Tools rid={rid} />
    {api.staffPrepCountsEnabled && <Fold title="Count sheets you send to staff"><StaffPrepCountReview key={rid} rid={rid} drafts={drafts} /></Fold>}
  </div>;
}

function Fold({ title, children }) {
  const [open, setOpen] = useState(false);
  return <section className={`${card} p-5`}><button type="button" className="w-full min-h-[44px] text-left text-lg font-bold text-jm-ink-strong" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} {title}</button>{open && <div className="jm-big mt-3 space-y-3">{children}</div>}</section>;
}
const Tools = ({ rid }) => <Fold title="Count areas and paper copy"><CountTools rid={rid} /></Fold>;

// The places the count walks through, and the paper backup. Read only when it's opened.
function CountTools({ rid }) {
  const [setup, setSetup] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [said, setSaid] = useState(""), code = STORE_CODES[rid];
  useEffect(() => {
    let live = true; setError("");
    Promise.resolve().then(() => api.nativePrepObservationSetup(rid)).then(d => live && setSetup(d)).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, epoch]);
  if (error) return <p role="alert" className={bad}>{error}</p>;
  if (!setup) return <p role="status">Loading…</p>;
  const zones = setup.zoneLayout || setup.proposedZoneLayout;
  return <>{code && <div><button type="button" className={alt} onClick={() => window.print()}>Print a blank Bulk count</button><PrintableCountSheet code={code} setup={setup} /></div>}
    {said && <p role="status" className="font-semibold text-jm-ok">{said}</p>}
    {!zones ? <p>Count areas aren't available on this server yet.</p> : <ZoneLayoutForm key={setup.zoneLayout?.header.id || "new"} products={setup.products} proposal={{ zones: zones.zones }}
      onSave={async (body, key) => { const r = await api.saveNativePrepZones(rid, body, key); if (!r?.header?.id) throw new Error("The count areas weren't confirmed. Try again."); setSaid("Count areas saved."); setEpoch(n => n + 1); }} />}</>;
}
