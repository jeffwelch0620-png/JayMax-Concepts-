import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { checkText } from "../lib/countChecks";
import { countNight } from "../lib/countDraft";
import { REASON_TEXT, partName } from "../lib/needsAction";
import { asDate, clock } from "../lib/prepList";
import { BULK_MADE_AT } from "../lib/prepTracks";
import { canonicalStoreId } from "../lib/purchaseContract";
import { errorText } from "../lib/useSave";
import { DEFAULT_TIMEZONE, countStamp } from "../lib/zoneCount";
import { alt, card, go } from "./BulkPrepSheetNew";
import { storeName } from "./BulkSupply";
import { CountMissed } from "./CountMissed";
import { CountWalkPaper } from "./CountWalkPaper";
import { ZoneLayoutForm } from "./EveningZoneCount";
import { NightCount } from "./NightCount";
import { StaffPrepCountReview } from "./StaffPrepCounts";

// The nightly count for managers (Jeff 2026-12-22, step 3 of the new screens): the closers' new screen in place of the
// old one, with who counted each part first, so a manager doesn't count what a closer already has.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
export const shift = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

// A count is filed under the calendar day it was saved, so one saved after midnight sits on the next day. The night it was
// counted for is what a manager asks about: until 6 AM that is still the night before, and a count from earlier in the
// day (before 3 PM) isn't tonight's. The same rule as the count screen's own (lib/nightCount.js savedTonight).
export function nightFlows({ night, tonight, filed, next }) {
  const after = f => { const c = next?.flows.find(x => x.track === f.track)?.count; return c && countNight(DEFAULT_TIMEZONE, asDate(c.performed_at)) === night ? c : null; };
  const early = c => { const at = countStamp(DEFAULT_TIMEZONE, asDate(c.performed_at)); return at.business_date === night && at.performed_at.slice(11, 13) < "15"; };
  // A count from before 3 PM isn't tonight's yet. On a night that has passed it is what that day's prep was worked out from.
  return filed.flows.map(f => { const late = after(f), soon = !late && !!f.count && early(f.count); return { ...f, count: late || (soon && night === tonight ? null : f.count), late: !!late, early: soon ? f.count : null }; }).filter(f => f.count || f.items_in_scope !== 0);
}

export function NightCountPage({ rid, initialDay, drafts, now }) {
  const at = now?.() || new Date(), tonight = countNight(DEFAULT_TIMEZONE, at), today = countStamp(DEFAULT_TIMEZONE, at).business_date, store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid];
  // A prep day's count is the night before it; a day still to come opens on tonight.
  const [night, setNight] = useState(() => { const n = initialDay ? shift(initialDay, -1) : tonight; return n > tonight ? tonight : n; }), [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [view, setView] = useState(null);
  const refresh = () => setEpoch(n => n + 1);
  useEffect(() => {
    let live = true; setData(null); setError("");
    const read = n => Promise.resolve().then(() => api.nightCountStatus(rid, n)).then(d => { if (d?.store_id !== store || d.night !== n || !Array.isArray(d.flows)) throw new Error("That answer was for another store or night."); return d; });
    Promise.all([read(night), night < today ? read(shift(night, 1)) : null]).then(([filed, next]) => live && setData({ filed, next })).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, store, night, today, epoch]);
  if (view === "count") return <div className="space-y-4" data-testid="night-count-page"><button type="button" className={alt} onClick={() => { setView(null); refresh(); }}>Back to who counted</button><NightCount rid={rid} manager now={now} held={drafts} /></div>;
  if (view?.missed) return <CountMissed rid={rid} eventId={view.missed} maker={maker ? storeName(maker) : null} now={now} onClose={() => { setView(null); refresh(); }} />;
  const flows = data ? nightFlows({ night, tonight, ...data }) : [], left = flows.filter(f => !f.count || f.early), here = night === tonight, morning = !here && night === shift(today, -1);
  return <div className="space-y-4" data-testid="night-count-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Nightly count</h1><p className="text-base text-jm-ink-2">Prepped food, counted at close. Tomorrow's prep comes from it.</p></div>
      <button type="button" className={alt} onClick={refresh}>Refresh</button></div>
    <section className={card + " p-5"} aria-label="Who counted"><div className="flex flex-wrap justify-between items-center gap-3"><h2 className={h2}>{here ? "Tonight" : dayText(night)}</h2>
        <span className="flex flex-wrap gap-2"><button type="button" className={alt} onClick={() => setNight(shift(night, -1))}>Night before</button>{!here && <button type="button" className={alt} onClick={() => setNight(shift(night, 1))}>Next night</button>}</span></div>
      {error ? <div role="alert" className={`${bad} mt-3 flex flex-wrap justify-between items-center gap-3`}><span>Couldn't read who counted: {error}</span><button type="button" className={alt} onClick={refresh}>Try again</button></div> : !data ? <p role="status" className="mt-2">Loading…</p> : <>
        <p className={`text-lg font-semibold ${left.length ? "text-jm-warn" : "text-jm-ok"}`}>{!flows.length ? "Nothing is planned to count here." : left.length ? `Not counted${here ? " yet" : ""}: ${left.map(f => partName(f.track)).join(", ")}` : "Every part is counted."}</p>
        {flows.map(f => { const missed = f.count?.not_counted || []; return <div key={f.track} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3 text-base" data-testid={`night-${f.track}`}><span><b className="block text-lg text-jm-ink-strong">{partName(f.track)}</b>
          {f.count ? `${f.count.counted_by}, ${clock(f.count.performed_at)}. ${f.count.lines} counted${f.count.corrected ? ", then corrected" : ""}.` : f.early ? `Not counted tonight. ${f.early.counted_by} counted it at ${clock(f.early.performed_at)}, before today's service.` : here ? "Nobody has saved this part." : "Nothing is saved for this night."}
          {f.count && f.early && <span className="block text-jm-warn font-semibold">That was before 3 PM, so nobody counted that night. The next morning's prep used it.</span>}
          {f.late && <span className="block text-jm-warn font-semibold">Saved after midnight, so it's dated {dayText(shift(night, 1))}. That morning's prep doesn't read it.</span>}
          {missed.map(m => <span key={m.product_id || m.name} className="block text-jm-warn font-semibold">{m.name} {REASON_TEXT[m.reason] || "wasn't counted"}.</span>)}
          {(f.count?.checks || []).map((c, i) => <span key={i} className="block text-jm-warn">{checkText(c)}</span>)}</span>
          {!!missed.length && (morning || f.late) && f.count.event_id && <button type="button" className={alt} onClick={() => setView({ missed: f.count.event_id })}>Count what was missed</button>}</div>; })}
        {here && !!flows.length && <button type="button" className={`${left.length ? go : alt} mt-4`} onClick={() => setView("count")}>{left.length ? "Count now" : "Count again"}</button>}
        {morning && flows.some(f => !f.count) && <p className="text-base mt-3">A count made now is dated today, so this morning's prep won't read it. Set those amounts on the prep list, then count tonight as usual.</p>}</>}</section>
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
  const [setup, setSetup] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [said, setSaid] = useState("");
  useEffect(() => {
    let live = true; setError("");
    Promise.resolve().then(() => api.nativePrepObservationSetup(rid)).then(d => live && setSetup(d)).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, epoch]);
  if (error) return <p role="alert" className={bad}>{error}</p>;
  if (!setup) return <p role="status">Loading…</p>;
  const zones = setup.zoneLayout || setup.proposedZoneLayout;
  return <>{!!setup.zoneLayout && <div><button type="button" className={alt} onClick={() => window.print()}>Print a blank count</button><CountWalkPaper rid={rid} setup={setup} /></div>}
    {said && <p role="status" className="font-semibold text-jm-ok">{said}</p>}
    {!!setup.zoneLayout && <p className="text-base">Change these when nobody is counting. An area with a new name starts empty.</p>}
    {!zones ? <p>Count areas aren't available on this server yet.</p> : <ZoneLayoutForm key={setup.zoneLayout?.header.id || "new"} products={setup.products} proposal={{ zones: zones.zones }}
      onSave={async (body, key) => { const r = await api.saveNativePrepZones(rid, body, key); if (!r?.header?.id) throw new Error("The count areas weren't confirmed. Try again."); setSaid("Count areas saved."); setEpoch(n => n + 1); }} />}</>;
}
