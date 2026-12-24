import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { canonicalStoreId } from "../lib/purchaseContract";
import { BULK_MADE_AT } from "../lib/prepTracks";
import { partName } from "../lib/needsAction";
import { asDate, clock, isAmount, short } from "../lib/prepList";
import { batchText, fixWith, fixedBatch, heldBecause, madeDays, noFix, onAList, stockRows, weighed } from "../lib/stock";
import { errorText, useSave } from "../lib/useSave";
import { Stepper, alt, box, card, go } from "./BulkPrepSheetNew";
import { storeName } from "./BulkSupply";
import { MadeNotReceived } from "./MadeNotReceived";

// Stock and batches (Jeff 2026-12-22, step 3 of the new screens): what was counted last and what came in since, what
// was made, and how to correct it. The same records and saves as the prep batch journal (PreparedBatchLedger.js): a
// fix keeps the old record in its history, and nothing here changes a count or the food cost.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const when = at => asDate(at).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const back = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
export const WRONG_AMOUNT = ["Typed the wrong amount", "Counted it again"], TAKE_BACK = ["Recorded twice", "Wrong item", "It was never made"];

export function StockPage({ rid, onOpen, drafts }) {
  const store = canonicalStoreId(rid), [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [flow, setFlow] = useState("all"), [find, setFind] = useState(""), [older, setOlder] = useState(false), [open, setOpen] = useState(null), [said, setSaid] = useState(null), [locked, setLocked] = useState(false);
  const refresh = () => setEpoch(n => n + 1);
  useEffect(() => {
    let live = true; setError("");
    // Deliveries only add a line to what is shown, so a failed read of them is said and never hides the rest.
    const bulk = BULK_MADE_AT[rid] ? api.bulkSupply(rid, back(todayISO(), 35)).then(d => { if (d?.store_id !== store) throw new Error("other store"); return d; }).catch(() => null) : Promise.resolve({ requests: [] });
    Promise.all([api.nativePrepObservationSetup(rid), api.nativePrepBatchSetup(rid), bulk]).then(([setup, batches, supply]) => {
      // A fix whose answer was lost but that did land is on the record now, so its kept request is done with.
      for (const k of drafts ? [...drafts.keys()] : []) if (String(k).startsWith(`save:batch-fix:${rid}:`) && batches.events.some(e => e.request_key === drafts.get(k)?.key)) drafts.delete(k);
      if (live) setData({ setup, batches, requests: supply && supply.requests, held: supply?.made_not_received || null }); }).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, store, epoch, drafts]);
  const rows = data ? stockRows(data.setup, data.batches.events, data.requests || [], store, data.held) : [], flows = [...new Set(rows.map(r => r.track).filter(Boolean))];
  const match = r => (flow === "all" || r.track === flow) && r.name.toLowerCase().includes(find.trim().toLowerCase()), shown = rows.filter(match);
  const made = data ? madeDays(data.batches.events, data.setup.products, todayISO(), older) : { days: [], older: 0 }, listed = new Set(shown.map(r => r.id));
  const days = made.days.map(d => ({ ...d, made: flow === "all" && !find.trim() ? d.made : d.made.filter(m => listed.has(m.event.product_id)) })).filter(d => d.made.length);
  return <div className="space-y-4" data-testid="stock-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Stock and batches</h1><p className="text-base text-jm-ink-2">What was counted, what was made, and how to correct it.</p></div>
      <button type="button" className={alt} disabled={locked} onClick={() => { setSaid(null); refresh(); }}>Refresh</button></div>
    {error && <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>Couldn't read the stock: {error}.{data ? " What's below may be out of date." : ""}</span><button type="button" className={alt} disabled={locked} onClick={refresh}>Try again</button></div>}
    {said && <div role="status" className="rounded-xl bg-jm-ok-soft text-jm-ok font-semibold p-3 text-base flex flex-wrap justify-between items-center gap-3"><span>{said.text}</span>{said.day && onOpen && <button type="button" className={alt} onClick={() => onOpen({ day: said.day, track: said.track, ...(said.track === "bulk" ? { sub: "list" } : {}) })}>Open that prep list</button>}</div>}
    {!data ? !error && <p role="status">Loading the stock…</p> : <>
      <div className="flex flex-wrap gap-2 items-center"><input aria-label="Find an item" placeholder="Find an item" className={`${box} min-h-[52px] flex-1 min-w-[200px]`} value={find} disabled={locked} onChange={e => setFind(e.target.value)} />
        {flows.length > 1 && <span className="flex flex-wrap gap-2" role="group" aria-label="Which prep">{["all", ...flows].map(f => <button type="button" key={f} disabled={locked} aria-pressed={flow === f} className={`${alt} ${flow === f ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => setFlow(f)}>{f === "all" ? "All" : partName(f)}</button>)}</span>}</div>
      <section className={card + " p-5"} aria-label="On hand"><h2 className={h2}>On hand</h2>
        <p className="text-base text-jm-ink-2">The last count, and what was recorded after it. What's been used since isn't taken off.</p>
        {data.requests === null && <p role="alert" className={`${note} mt-2`}>Couldn't read the Bulk deliveries, so anything that came in since the count, or is still at the Bulk kitchen, isn't shown.</p>}
        {!shown.length && <p className="text-base mt-2">No item matches.</p>}
        {shown.map(r => <div key={r.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid="stock-row"><span className="text-base"><b className="block text-lg text-jm-ink-strong">{r.name}</b>
          {r.counted ? `Counted ${when(r.at)}` : "Not counted yet"}{r.made ? `. ${r.made} made since` : ""}{r.came ? `. ${r.came} came in since` : ""}{r.there && <b className={`block ${r.past ? "text-jm-warn" : "text-jm-ink-strong"}`}>{r.there} made, not received{r.past ? ". Some is past its date" : ""}</b>}</span>
          <span className="text-right"><b className={`block text-2xl ${r.counted ? "text-jm-ink-strong" : "text-jm-warn"}`}>{r.counted || "No count"}</b>{r.par && <span className="text-base text-jm-ink-2">Highest par {r.par}</span>}</span></div>)}</section>
      {data.held && <MadeNotReceived rid={rid} data={data.held} maker={storeName(BULK_MADE_AT[rid])} onDone={refresh} />}
      <section className={card + " p-5"} aria-label="What was made"><h2 className={h2}>What was made</h2>
        {!days.length && <p className="text-base mt-2">{older ? "Nothing is recorded." : "Nothing recorded in the last two weeks."}</p>}
        {days.map(d => <div key={d.day} className="mt-4"><h3 className="text-lg font-bold text-jm-ink-strong">{dayText(d.day)}</h3>
          {d.made.map(({ event: e, name }) => { const gone = e.kind === "void"; return <div key={e.id} className="border-t border-jm-line mt-2 pt-2" data-testid="made-row"><div className="flex flex-wrap justify-between items-center gap-3">
            <span className="text-base"><b className="block text-lg text-jm-ink-strong">{name}</b>{gone ? <b className="text-jm-ink-2">Taken back: {e.reason}</b> : <>{batchText(e)}, {clock(e.performed_at)}{e.kind === "replacement" ? <b className="text-jm-warn"> Corrected: {e.reason}</b> : ""}</>}</span>
            {!gone && <button type="button" className={alt} aria-label={`Fix ${name}, ${batchText(e)}, ${dayText(d.day)}`} aria-expanded={open === e.id} disabled={locked} onClick={() => { setSaid(null); setOpen(open === e.id ? null : e.id); }}>Fix it</button>}{gone && <Earlier rid={rid} event={e} />}</div>
            {open === e.id && !gone && <Fix key={e.id} rid={rid} event={e} name={name} recipes={data.batches.recipes} products={data.setup.products} onBusy={setLocked} drafts={drafts} onClose={() => setOpen(null)} onStale={refresh}
              onSaved={(text, onList) => { setOpen(null); setSaid({ text: onList ? `${text} It was on the prep list for ${dayText(e.business_date)}, which now asks you to confirm the change.` : text, ...(onList ? { day: e.business_date, track: data.setup.tracks?.[e.product_id] || (data.setup.tracks ? "bulk" : "daily") } : {}) }); refresh(); }} />}</div>; })}</div>)}
        {!older && made.older > 0 && <button type="button" className={`${alt} mt-4`} disabled={locked} onClick={() => setOlder(true)}>Show {made.older} older</button>}</section></>}
  </div>;
}

function Fix({ rid, event, name, recipes, products, drafts, onBusy, onClose, onStale, onSaved }) {
  const store = canonicalStoreId(rid), [review, setReview] = useState(null), [error, setError] = useState(""), [again, setAgain] = useState(0), [way, setWay] = useState(null), save = useSave(`batch-fix:${rid}`, drafts);
  const was = event.review_snapshot?.batch?.output_quantity, unit = event.review_snapshot?.outputUnit || event.base_unit, [amount, setAmount] = useState(() => was == null ? "" : short(was)), [reason, setReason] = useState("");
  useEffect(() => {
    let live = true; setReview(null); setError("");
    Promise.resolve().then(() => api.nativePrepCorrectionReview(rid, event.id)).then(r => { if (r?.store_id !== store || r.selectedEventId !== event.id) throw new Error("That answer was for another batch."); if (live) setReview(r); }).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, store, event.id, again]);
  useEffect(() => () => onBusy(false), [onBusy]);   // closed or replaced while saving: the page is free again
  const fix = fixWith(event, recipes), canFix = !!fix, ok = way === "void" ? !!reason.trim() : isAmount(amount) && Number(amount) > 0 && amount !== short(was) && Number(amount) !== Number(was) && !!reason.trim();
  const id = `fix:${event.id}`, onList = onAList(review, event), closed = (review?.savedPeriods || []).some(p => !p.reopened);
  async function send() {
    onBusy(true);   // nothing else on the page moves while this is on its way, so its answer is always shown
    const change = way === "void" ? { kind: "void", reason: reason.trim(), replacement: null } : { kind: "replacement", reason: reason.trim(), replacement: fixedBatch(event, recipes, String(amount).trim()) };
    const r = await save.run(id, async () => { const p = await api.previewNativePrepBatchChange(rid, event.id, change); return { body: { change, expected_review_hash: p.reviewHash, reviewed: true } }; },
      a => api.saveNativePrepBatchChange(rid, event.id, a.body, a.key), (x, a) => x?.event?.store_id === store && x.event.predecessor_id === event.id && x.event.kind === a.body.change.kind, JSON.stringify([change.kind, change.reason, change.replacement?.output_quantity ?? null]));
    if (!save.isLive()) return;
    onBusy(false);
    if (r) onSaved(way === "void" ? `${name}: ${batchText(event)} taken back.` : `${name} is now ${short(amount)} ${unit} instead of ${short(was)}.`, onList);
    else if (save.status() === 409) setAgain(n => n + 1);
  }
  const pick = w => { setWay(w); setReason(""); save.clear(); };
  return <div className="mt-3 rounded-xl bg-jm-surface-2 p-4 space-y-3" aria-label={`Fix ${name}`}>
    {error ? <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>Couldn't check what this is tied to: {error}</span><button type="button" className={alt} onClick={() => setAgain(n => n + 1)}>Try again</button></div>
      : !review ? <p role="status">Checking what this is tied to…</p>
        : review.gate.status !== "eligible_for_preview" ? <p role="alert" className={note}>{heldBecause(review, event, products)}</p> : <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="What was wrong"><button type="button" aria-pressed={way === "replacement"} disabled={!canFix || !!save.busy} className={`${alt} ${way === "replacement" ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => pick("replacement")}>The amount is wrong</button>
            <button type="button" aria-pressed={way === "void"} disabled={!!save.busy} className={`${alt} ${way === "void" ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => pick("void")}>It shouldn't be here</button></div>
          {!canFix && <p className={note}>{noFix(event, recipes)}</p>}
          {way === "replacement" && <><div className="flex flex-wrap items-center gap-3"><b className="text-base">How much was really made?</b><Stepper value={amount} by={1} name={`${name} really made`} disabled={!!save.busy} onChange={v => { save.clear(); setAmount(v); }} /><span className="text-base">{unit}</span></div>
            <p className="text-base text-jm-ink-2">Recorded as {short(was)} {unit}. {!fix.same ? "The recipe changed after this was recorded, so its ingredients follow the recipe as it is now." : weighed(event) ? "Ingredients that were weighed stay as they were; the rest follow the recipe." : "Its ingredients follow the recipe."}</p></>}
          {way && <fieldset disabled={!!save.busy} className="space-y-2"><legend className="text-base font-semibold text-jm-ink">Why?</legend>
            <div className="flex flex-wrap gap-2">{(way === "void" ? TAKE_BACK : WRONG_AMOUNT).map(t => <button type="button" key={t} aria-pressed={reason === t} className={`${alt} ${reason === t ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => setReason(t)}>{t}</button>)}</div>
            <input aria-label="Another reason" placeholder="Or type why" className={`${box} w-full min-h-[52px]`} maxLength={500} value={[...TAKE_BACK, ...WRONG_AMOUNT].includes(reason) ? "" : reason} onChange={e => setReason(e.target.value)} /></fieldset>}
          {way === "void" && onList && !fix?.same && <p className={note}>It's on a prep list, and its recipe has changed since, so it can't be recorded on that list again. {fix ? "If something was made, correct the amount instead." : "If something was made, have an owner correct the amount before you take this back."}</p>}
          {way && closed && <p className={note}>A saved prep report covers this day. It keeps its old numbers.</p>}
          {way && <button type="button" className={go} disabled={!!save.busy || !ok} onClick={send}>{save.busy ? "Saving…" : way === "void" ? `Take back ${batchText(event)}` : `Save ${isAmount(amount) ? short(amount) : ""} ${unit}`}</button>}</>}
    {save.error?.id === id && <p role="alert" className={bad}>{save.error.text}</p>}
    <div className="flex flex-wrap gap-2">{event.revision > 1 && <Earlier rid={rid} event={event} />}<button type="button" className={alt} disabled={!!save.busy} onClick={onClose}>Close</button>
      {(save.status() === 409 || (review && review.gate.status !== "eligible_for_preview")) && <button type="button" className={alt} onClick={onStale}>Refresh the page</button>}</div>
  </div>;
}

// What this batch said before it was corrected.
function Earlier({ rid, event }) {
  const [was, setWas] = useState(null), [error, setError] = useState("");
  async function read() { try { const h = await api.nativePrepBatchHistory(rid, event.root_id); setWas(h.events.filter(e => e.id !== event.id)); setError(""); } catch (e) { setError(errorText(e)); } }
  return was ? <ul className="w-full text-base">{was.map(e => <li key={e.id}>Before: {batchText(e)}. {e.reason}</li>)}</ul> : <><button type="button" className={alt} onClick={read}>What it said before</button>{error && <p role="alert" className={`${bad} w-full`}>{error}</p>}</>;
}
