import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { canonicalStoreId } from "../lib/purchaseContract";
import { BULK_MADE_AT, bulkDayGroup, bulkDayGroupLabel } from "../lib/prepTracks";
import { lookFirst } from "../lib/countChecks";
import { checkFirst } from "../lib/notCounted";
import { short } from "../lib/prepList";
import { errorText, useSave } from "../lib/useSave";
import { BulkQuickCount } from "./BulkQuickCount";
import { BulkPrepSheetNew, alt, box, card, go } from "./BulkPrepSheetNew";
import { ManifestButton, SpotForm, StepForm, hasManifest, nextRunDate, storeName } from "./BulkSupply";
import { Receive } from "./ManagerToday";
import { CountNotes, HoldingFor, MadeNotReceived } from "./MadeNotReceived";

// The Bulk page (Jeff 2026-12-22, step 2 of the new screens). The kitchen that makes Bulk gets the Bulk prep sheet and
// what it still owes; a store whose Bulk is made elsewhere (Bert's at Rudd's) sends its count, checks in what arrives
// and sees what is still owed to it. Same reads and saves as the old Bulk panels (BulkSupply.js).
const h2 = "font-display text-2xl font-bold text-jm-ink-strong";
const note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const back = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const tidy = v => String(Math.round(Number(v) * 100) / 100);
const me = () => api.currentSession?.()?.user?.name || "the signed-in manager";
// In the item's own container when the line has one (2 buckets), else in its base unit.
export const lineAmount = (v, l) => v == null ? "not set" : Number(l.factor) > 0 && l.source_unit ? `${tidy(Number(v) / Number(l.factor))} ${l.source_unit}` : `${tidy(v)} ${l.base_unit}`;
const STATUS = { requested: ["Being made", "text-jm-ink-2"], sent: ["Sent, not checked in", "text-jm-warn"], accepted: ["Checked in", "text-jm-ok"], cancelled: ["Cancelled", "text-jm-ink-2"] };

export function BulkPage({ rid, user, initialDay, onOpen }) {
  const store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid], [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [pending, setPending] = useState(false);
  const refresh = () => setEpoch(n => n + 1);
  useEffect(() => {
    let live = true; setError("");
    api.bulkSupply(rid, back(todayISO(), 28)).then(d => { if (d?.store_id !== store || !Array.isArray(d.requests)) throw new Error("That answer was for another store."); if (live) setData(d); }).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, store, epoch]);
  const requests = data?.requests || [], mine = requests.filter(r => r.store_id === store), forOthers = requests.filter(r => r.maker_store_id === store && r.store_id !== store);
  const owed = data?.open_shortfalls || [], arriving = mine.filter(r => r.status === "sent"), toMake = forOthers.filter(r => r.status === "requested" && r.kind === "spot"), rest = (maker ? mine : forOthers).filter(r => !arriving.includes(r) && !toMake.includes(r));
  const failed = error && <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>Couldn't read the Bulk deliveries: {error}</span><button type="button" className={alt} onClick={refresh}>Try again</button></div>;
  const owedCard = !!owed.length && <section className={card + " p-5"} aria-label="Still owed"><h2 className={h2}>Still owed</h2>{owed.map(s => <p key={`${s.request_id}:${s.product_id}`} className="border-t border-jm-line py-3 text-base"><b className="text-jm-ink-strong">{s.name}</b>{s.store_id !== store ? ` for ${storeName(s.store_id)}` : ""}: {tidy(s.shortfall_base_quantity)} {s.base_unit} short from {dayText(s.run_date)}</p>)}</section>;
  const older = !!rest.length && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Last four weeks: {rest.length}</summary>{rest.map(r => <PastRequest key={r.id} rid={rid} request={r} mine={r.store_id === store} onDone={refresh} />)}</details>;
  if (!maker) return <div className="space-y-4" data-testid="bulk-page">
    <BulkPrepSheetNew key={rid} rid={rid} initialDay={bulkDayGroup(initialDay || "") ? initialDay : undefined} />
    {onOpen && <button type="button" className={alt} onClick={() => onOpen({ track: "bulk", day: initialDay || todayISO(), sub: "list" })}>Open the dated Bulk list</button>}
    {failed}
    {toMake.map(r => <section key={r.id} className={card + " p-5 space-y-3 jm-big"} aria-label={`Extra for ${storeName(r.store_id)}`}><h2 className={h2}>Extra for {storeName(r.store_id)}, needed {dayText(r.run_date)}</h2>
      {r.lines.map(l => <p key={l.ordinal} className="text-base"><b className="text-jm-ink-strong">{l.name}</b>: {tidy(l.requested_base_quantity)} {l.base_unit}{l.reason ? `. ${l.reason}` : ""}</p>)}<StepForm rid={rid} request={r} action="fulfill" onDone={refresh} /></section>)}
    <HoldingFor lots={data?.made_not_received?.holding} storeName={storeName} />
    {owedCard}{older}</div>;
  return <div className="space-y-4" data-testid="bulk-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Bulk</h1><p className="text-base text-jm-ink-2">Made at {storeName(maker)} for {storeName(store)}.</p></div><button type="button" className={alt} disabled={pending} onClick={refresh}>Refresh</button></div>
    {failed}{!data && !error && <p role="status">Loading Bulk…</p>}
    {data && <>
      {arriving.map(r => <section key={r.id} className={card + " p-5"} aria-label="Check in Bulk"><h2 className={h2}>Check in: {r.kind === "spot" ? "extra" : "Bulk run"}, {dayText(r.run_date)}</h2><p className="text-base mb-1">Count what arrives. Lower a number if some is missing.</p>
        <Receive rid={rid} request={r} by={user?.name || "the signed-in manager"} held={data.made_not_received} onDone={refresh} />{hasManifest(r) && <div className="mt-3"><ManifestButton rid={rid} request={r} /></div>}</section>)}
      <MadeNotReceived rid={rid} data={data.made_not_received} maker={storeName(maker)} onDone={refresh} />
      {owedCard}
      <SendCount rid={rid} maker={maker} initialDay={bulkDayGroup(initialDay || "") ? initialDay : null} requests={mine} round={epoch} onDone={refresh} onOpen={onOpen} />
      <Extra rid={rid} maker={maker} onDone={refresh} onPending={setPending} />{older}</>}
  </div>;
}

// Bert's count becomes its request: par minus what was counted and what is made and not received, shown before it goes.
function SendCount({ rid, maker, initialDay, requests, round, onDone, onOpen }) {
  const [day, setDay] = useState(initialDay || nextRunDate()), [plan, setPlan] = useState(null), [error, setError] = useState(""), [again, setAgain] = useState(0), save = useSave(`bulk-count:${rid}`), seq = useRef(0);
  const sent = requests.find(r => r.kind === "scheduled" && r.run_date === day && r.status !== "cancelled"), group = bulkDayGroup(day), ident = sent?.id;
  useEffect(() => {
    const n = ++seq.current; setPlan(null); setError("");
    if (!group || ident) return undefined;
    (async () => {
      const latest = (await api.prepDayDraft(rid, day, "bulk")).counts?.find(c => c.latest);
      if (!latest) return { missing: true };
      const body = { run_date: day, kind: "scheduled", day_group: group, count_event_id: latest.id, note: `Sent by ${me()}` };
      return { body, count: latest, ...await api.previewBulkRequest(rid, body) };
    })().then(p => { if (n === seq.current) setPlan(p); }).catch(e => n === seq.current && setError(errorText(e)));
    return () => { seq.current += 1; };
  }, [rid, day, group, ident, again, round]);   // round: a delivery checked in or received on this page changes what is needed
  useEffect(() => { if (ident) save.forget(day); }, [ident, day]); // eslint-disable-line react-hooks/exhaustive-deps
  async function send() {
    const r = await save.run(day, async () => ({ body: { request: plan.body, expected_review_hash: plan.reviewHash, reviewed: true } }), a => api.sendBulkRequest(rid, a.body, a.key), x => !!x?.request?.id, `${plan.reviewHash}:${plan.body.count_event_id}`);
    if (!save.isLive()) return;
    onDone(); if (!r) setAgain(n => n + 1);   // read again either way: a request whose answer was lost may be there
  }
  const lines = plan?.review?.lines || [], ask = lines.filter(l => Number(l.requested_base_quantity) > 0), enough = lines.length - ask.length;
  return <section className={card + " p-5 space-y-3"} aria-label="Send the Bulk count"><div className="flex flex-wrap justify-between items-center gap-3"><h2 className={h2}>Send the count to {storeName(maker)}</h2>
      <input type="date" aria-label="Bulk run" className={`${box} min-h-[52px]`} value={day} disabled={!!save.busy} onChange={e => e.target.value && setDay(e.target.value)} /></div>
    <p className="text-base text-jm-ink-2">{bulkDayGroupLabel(day)}{group ? `, ${dayText(day)}` : ""}</p>
    {sent ? <p className="text-base"><b className={STATUS[sent.status][1]}>{sent.status === "requested" ? `Sent. ${storeName(maker)} has it.` : STATUS[sent.status][0]}</b></p> : !group ? null
      : error ? <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>{error}</span><button type="button" className={alt} onClick={() => setAgain(n => n + 1)}>Try again</button></div>
        : !plan ? <p role="status">Working out what you need…</p>
          : plan.missing ? <div className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>There's no Bulk count from {dayText(back(day, 1))}. It can be sent once that night is counted.</span>{onOpen && back(day, 1) <= todayISO() && <button type="button" className={alt} onClick={() => onOpen({ track: "bulk", day, sub: "count" })}>Open the count</button>}</div>
            : <><CountNotes found={plan.review} />{(plan.review?.not_counted || []).map(x => <p key={x.product_id} role="alert" className={note}>{checkFirst(x)}</p>)}
              {(plan.checks || []).map((c, i) => <p key={i} role="alert" className={note}>{lookFirst(c)}</p>)}
              {ask.map(l => <div key={l.ordinal} className="border-t border-jm-line pt-3 flex flex-wrap justify-between items-center gap-3 text-base"><span><b className="block text-lg text-jm-ink-strong">{l.name}</b>Par {short(l.target_par)} {l.source_unit}, have {lineAmount(l.counted_base_quantity, l)}{Number(l.not_received_base_quantity) > 0 ? `, ${lineAmount(l.not_received_base_quantity, l)} made and not received` : ""}</span><b className="text-2xl text-jm-ink-strong">{lineAmount(l.requested_base_quantity, l)}</b></div>)}
              <p className="text-base text-jm-ink-2">{ask.length ? enough ? `${enough} more ${enough === 1 ? "item has" : "items have"} enough.` : "" : "You have enough of every item."}</p>
              <button type="button" className={go} disabled={!!save.busy} onClick={send}>{save.busy ? "Sending…" : save.waiting(day) ? "Send the same again" : `Send to ${storeName(maker)}`}</button></>}
    {save.error && !sent && <p role="alert" className={bad}>{save.error.text}</p>}
  </section>;
}

// Anything outside a run: a quick count that works out what will run short, or an extra asked for directly.
function Extra({ rid, maker, onDone, onPending }) {
  const [form, setForm] = useState(null), [items, setItems] = useState([]), [prefill, setPrefill] = useState(null), [held, setHeld] = useState(false);
  const hold = v => { setHeld(v); onPending(v); };
  useEffect(() => {
    if (form !== "spot") return undefined;
    let live = true;
    api.prepPlanning(rid).then(p => { if (!live) return; const name = Object.fromEntries((p.products || []).map(v => [v.product_id, v.name])), unit = Object.fromEntries((p.unitProfiles || []).map(u => [u.id, u.source_unit]));
      setItems((p.plans || []).filter(x => x.active && x.track === "bulk").map(x => ({ product_id: x.product_id, name: name[x.product_id] || x.product_id, unit: unit[x.unit_profile_id] || "", profile: x.unit_profile_id }))); }).catch(() => {});
    return () => { live = false; };
  }, [rid, form]);
  const show = id => { setPrefill(null); setForm(form === id ? null : id); };
  return <section className={card + " p-5 space-y-3"} aria-label="Between runs"><h2 className={h2}>Between runs</h2>
    <div className="flex flex-wrap gap-2"><button type="button" className={alt} aria-expanded={form === "spot"} disabled={held} onClick={() => show("spot")}>Ask {storeName(maker)} for something extra</button><button type="button" className={alt} aria-expanded={form === "quick"} disabled={held} onClick={() => show("quick")}>Quick Bulk count</button></div>
    <div className="jm-big">{form === "spot" && <SpotForm rid={rid} items={items} initial={prefill} onPending={hold} onSent={() => { hold(false); setForm(null); setPrefill(null); onDone(); }} />}
      {form === "quick" && <BulkQuickCount rid={rid} onPending={hold} onSpot={(rows, runDate) => { setPrefill({ rows, runDate }); setForm("spot"); }} />}</div></section>;
}

function PastRequest({ rid, request, mine, onDone }) {
  const save = useSave(`bulk-cancel:${request.id}`), [label, tone] = STATUS[request.status] || [request.status, ""], [sure, setSure] = useState(false);
  async function cancel() { const r = await save.run("cancel", async () => ({ body: { action: "cancel", note: `Cancelled by ${me()}` } }), a => api.signBulkStep(rid, request.id, a.body, a.key), x => !!x?.request?.id); if (r) onDone(); }
  return <div className="border-t border-jm-line py-3 text-base" data-testid="past-request"><p><b className="text-lg text-jm-ink-strong">{request.kind === "spot" ? "Extra" : "Bulk run"}, {dayText(request.run_date)}{mine ? "" : ` for ${storeName(request.store_id)}`}</b>. <b className={tone}>{label}</b></p>
    <ul className="list-disc pl-5">{request.lines.filter(l => Number(l.requested_base_quantity) > 0 || Number(l.sent_base_quantity) > 0).map(l => <li key={l.ordinal}>{l.name}: asked {lineAmount(l.requested_base_quantity, l)}{l.sent_base_quantity != null ? `, sent ${lineAmount(l.sent_base_quantity, l)}` : ""}{Number(l.held_base_quantity) > 0 ? `, ${lineAmount(l.held_base_quantity, l)} kept there` : ""}{l.accepted_base_quantity != null ? `, arrived ${lineAmount(l.accepted_base_quantity, l)}` : ""}{Number(l.still_there_base_quantity) > 0 ? `, ${lineAmount(l.still_there_base_quantity, l)} still there then` : ""}</li>)}</ul>
    <div className="flex flex-wrap gap-2 mt-2">{hasManifest(request) && <ManifestButton rid={rid} request={request} />}
      {mine && request.status === "requested" && (sure ? <><button type="button" className={go} disabled={!!save.busy} onClick={cancel}>{save.busy ? "Cancelling…" : "Yes, cancel it"}</button><button type="button" className={alt} disabled={!!save.busy} onClick={() => setSure(false)}>Keep it</button></> : <button type="button" className={alt} onClick={() => setSure(true)}>Cancel this request</button>)}</div>
    {save.error && <p role="alert" className={bad}>{save.error.text}</p>}</div>;
}
