import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { asDate } from "../lib/prepList";
import { receivedBase } from "../lib/needsAction";
import { PLACE, REASONS, amountOf, asLine, lotKey, maybeCounted, unitFor } from "../lib/notReceived";
import { useSave } from "../lib/useSave";
import { Stepper, alt, card, go } from "./BulkPrepSheetNew";

// This store's stock that is still at the Bulk kitchen, with what to do about it: receive any part of it, as often as
// it takes, or throw it out. Used on the Bulk page and the Stock page.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
export const when = at => asDate(at).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// The last count already has what was here for it, so stock that moved before it must not be added again.
export function WasItCounted({ value, onChange, lastCountAt, disabled }) {
  return <div role="group" aria-label="When it got here" className="space-y-2"><b className="block text-base text-jm-ink-strong">Was it here for the last count, {when(lastCountAt)}?</b>
    <div className="flex flex-wrap gap-2">{[[false, "No, it just got here"], [true, "Yes, it's in that count"]].map(([v, t]) => <button type="button" key={t} aria-pressed={value === v} disabled={disabled} className={`${alt} ${value === v ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => onChange(v)}>{t}</button>)}</div></div>;
}

// Bulk that nobody said wasn't in the count is taken as counted, so it is never taken off the need twice.
export function CountNotes({ found, className = warn }) {
  const open = found?.not_checked_in || [], later = found?.taken_as_counted || [];
  return <>{!!open.length && <p role="alert" className={className}>Check in the delivery first: {open.join(", ")}. Until then it's taken as already in this count.</p>}
    {!!later.length && <p role="alert" className={className}>{later.join(", ")} came in from the Bulk kitchen, and nobody said if this count has it. It's taken as already counted.</p>}</>;
}

function Lot({ rid, lot, data, lastCountAt, save, onDone }) {
  const id = lotKey(lot), line = asLine(lot), unit = unitFor(lot), [way, setWay] = useState(null), [typed, setTyped] = useState(unit.sent), [reason, setReason] = useState(lot.past_date ? "past_date" : ""), [counted, setCounted] = useState(null);
  const here = Number(lot.movable_base_quantity) > 0, waiting = !!save.waiting(id), [seen, setSeen] = useState(null), busy = !!save.busy || seen === data, ask = way === "received" && maybeCounted(lastCountAt, lot.signed_at);
  const ok = /^\d+(\.\d+)?$/.test(typed) && Number(typed) > 0 && Number(typed) <= Number(unit.sent) && (way === "received" ? !ask || counted !== null : !!reason);
  // What is left changed, or a count came in: start over from what is there now.
  useEffect(() => { setWay(null); setTyped(unit.sent); setCounted(null); }, [lot.movable_base_quantity, lastCountAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = w => { save.clear(); setWay(way === w ? null : w); setTyped(unit.sent); setCounted(null); };
  async function send() {
    const r = await save.run(id, async () => ({ body: { action: way, lines: [{ request_id: lot.request_id, ordinal: lot.ordinal, base_quantity: receivedBase(line, typed) }], ...(way === "thrown_out" ? { reason } : ask ? { [counted ? "in_count_at" : "not_in_count_at"]: lastCountAt } : {}) } }),
      a => api.moveHeldBulk(rid, a.body, a.key), (x, a) => x?.request_key === a.key);
    // Nothing more can be pressed here until the page has read what is left.
    if (r && save.isLive()) { setWay(null); setSeen(data); onDone(r); }
  }
  return <div className="border-t border-jm-line mt-3 pt-3 space-y-3" data-testid="not-received">
    <div className="flex flex-wrap justify-between items-center gap-3"><span className="text-base"><b className="block text-lg text-jm-ink-strong">{lot.name}</b>Made {dayText(lot.made_on)}, day {lot.day}. {lot.past_date ? "" : `Use it before ${dayText(lot.last_day)}. `}{lot.packaging || ""}</span>
      <b className="text-2xl text-jm-ink-strong">{amountOf(Number(lot.movable_base_quantity) + Number(lot.waiting_base_quantity), lot)}</b></div>
    {lot.past_date && <p className={warn}>This is day {lot.day}. It doesn't count toward what you need any more. {here ? "Throw it out." : "Check it in first, then have it thrown out."}</p>}
    {Number(lot.waiting_base_quantity) > 0 && <p className="text-base">{here ? `${amountOf(lot.waiting_base_quantity, lot)} of it was` : "It was"} sent and isn't checked in yet.</p>}
    {here && <div className="flex flex-wrap gap-2"><button type="button" className={alt} aria-label={`Receive ${lot.name}`} aria-expanded={way === "received"} disabled={busy || waiting} onClick={() => pick("received")}>Receive</button>
      <button type="button" className={alt} aria-label={`Throw out ${lot.name}`} aria-expanded={way === "thrown_out"} disabled={busy || waiting} onClick={() => pick("thrown_out")}>Throw it out</button></div>}
    {waiting && <button type="button" className={go} disabled={busy} onClick={send}>{save.busy === id ? "Saving…" : "Try the same save again"}</button>}
    {here && way && !waiting && <div className="rounded-xl bg-jm-surface-2 p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3"><b className="text-base">{way === "received" ? "How much came?" : "How much is thrown out?"}</b><Stepper value={typed} by={unit.step} max={Number(unit.sent)} name={`${way === "received" ? "Received" : "Thrown out"} ${lot.name}`} disabled={busy} onChange={v => { save.clear(); setTyped(v); }} /><span className="text-base">of {unit.sent} {unit.unit}</span></div>
      {ask && <WasItCounted value={counted} onChange={setCounted} lastCountAt={lastCountAt} disabled={busy} />}
      {way === "thrown_out" && <div role="group" aria-label="Why" className="flex flex-wrap gap-2">{REASONS.map(([v, t]) => <button type="button" key={v} aria-pressed={reason === v} disabled={busy} className={`${alt} ${reason === v ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => setReason(v)}>{t}</button>)}</div>}
      <button type="button" className={go} disabled={busy || !ok} onClick={send}>{save.busy === id ? "Saving…" : way === "received" ? `Receive ${typed || "0"} ${unit.unit}` : `Throw out ${typed || "0"} ${unit.unit}`}</button></div>}
    {save.error?.id === id && <p role="alert" className={bad}>{save.error.text}</p>}
  </div>;
}

// data: the made_not_received part of the Bulk supply read; null until the server is set up for it.
export function MadeNotReceived({ rid, data, maker, onDone }) {
  const save = useSave(`held:${rid}`), was = useRef({});
  // A save whose answer was lost did land when the amount it was for is different now, so it isn't sent again.
  useEffect(() => { if (!data) return; const now = Object.fromEntries(data.lots.map(l => [lotKey(l), l.movable_base_quantity])); Object.keys(was.current).forEach(k => { if (now[k] !== was.current[k]) { save.forget(k); save.clear(); } }); was.current = now; }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data || (!data.lots.length && !data.recent.length)) return null;
  async function takeBack(m) {
    const r = await save.run(m.id, async () => ({ body: { action: "taken_back", move_id: m.id } }), a => api.moveHeldBulk(rid, a.body, a.key), (x, a) => x?.request_key === a.key);
    if (r && save.isLive()) onDone(r);
  }
  return <section className={card + " p-5"} aria-label={PLACE}><h2 className={h2}>{PLACE}</h2>
    <p className="text-base text-jm-ink-2">Yours, still at {maker}. It counts toward what you need, so don't count it at night.</p>
    {!data.lots.length && <p className="text-base mt-2">Nothing is waiting there.</p>}
    {data.lots.map(l => <Lot key={lotKey(l)} rid={rid} lot={l} data={data} lastCountAt={data.last_count_at} save={save} onDone={onDone} />)}
    {!!data.recent.length && <details className="border-t border-jm-line mt-3 pt-3"><summary className="text-base font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Received or thrown out this week: {data.recent.length}</summary>
      {data.recent.map(m => <div key={m.id} className="border-t border-jm-line py-3 flex flex-wrap justify-between items-center gap-3 text-base" data-testid="held-move"><span><b className="text-jm-ink-strong">{m.name}</b>: {amountOf(m.base_quantity, m)} {m.action === "received" ? "received" : `thrown out (${(REASONS.find(([v]) => v === m.reason) || ["", "other"])[1].toLowerCase()})`}, {when(m.recorded_at)}</span>
        <button type="button" className={alt} aria-label={`Take back ${m.name}, ${amountOf(m.base_quantity, m)}`} disabled={!!save.busy} onClick={() => takeBack(m)}>{save.busy === m.id ? "Saving…" : "Take it back"}</button>
        {save.error?.id === m.id && <p role="alert" className={`${bad} w-full`}>{save.error.text}</p>}</div>)}</details>}
  </section>;
}

// The Bulk kitchen's side: whose stock is in its cooler. A list to look at; none of it is in the kitchen's own numbers.
export function HoldingFor({ lots, storeName }) {
  const stores = [...new Set((lots || []).map(l => l.store_id))];
  return stores.map(s => <section key={s} className={card + " p-5"} aria-label={`Holding for ${storeName(s)}`}><h2 className={h2}>Holding for {storeName(s)}</h2>
    <p className="text-base text-jm-ink-2">This is {storeName(s)} stock. Leave it out of your count.</p>
    {lots.filter(l => l.store_id === s).map(l => <div key={lotKey(l)} className="border-t border-jm-line py-3 flex flex-wrap justify-between items-center gap-3 text-base" data-testid="holding"><span><b className="block text-lg text-jm-ink-strong">{l.name}</b>Made {dayText(l.made_on)}, day {l.day}. {l.packaging || ""}{l.past_date ? <b className="block text-jm-warn">Past its date. {storeName(s)} records it when it's thrown out.</b> : null}</span>
      <b className="text-2xl text-jm-ink-strong">{amountOf(Number(l.movable_base_quantity) + Number(l.waiting_base_quantity), l)}</b></div>)}</section>);
}
