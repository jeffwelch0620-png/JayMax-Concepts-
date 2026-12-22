import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { RESTAURANTS, todayISO } from "../lib/calc";
import { canonicalStoreId } from "../lib/purchaseContract";
import { BULK_MADE_AT, prepTracks } from "../lib/prepTracks";
import { REASON_TEXT, needsAction, partFailed, partName, prepDone, receiveUnit, receivedBase } from "../lib/needsAction";
import { ManifestButton, storeName } from "./BulkSupply";
import { CountMissed } from "./CountMissed";
import { previousDay } from "./NightCountStatus";

// The new Managers page (Jeff 2026-12-21, his Managers mockup): what needs a manager first, then Bulk to check
// in, last night's count and today's prep. It makes the same reads as the old page (ManagerOverviewTab.js)
// and the same accept step. A read that failed is named, and the page never says all is well over one.

const card = "bg-jm-surface border border-jm-line rounded-2xl p-5";
const go = "min-h-[60px] rounded-xl px-5 text-lg font-bold bg-jm-accent text-jm-on-accent disabled:opacity-40";
const alt = "min-h-[52px] rounded-xl px-4 text-base font-semibold bg-jm-surface text-jm-ink-strong border-2 border-jm-line-strong disabled:opacity-40";
const h2 = "font-display text-2xl font-bold text-jm-ink-strong";
const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
const time = at => { const d = new Date(String(at || "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1")); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
const weekBefore = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); };

const tidy = n => String(Math.round(n * 100) / 100);

function Receive({ rid, request, by, onDone }) {
  const lines = request.lines.filter(l => Number(l.sent_base_quantity) > 0);
  const [typed, setTyped] = useState(() => Object.fromEntries(lines.map(l => [l.ordinal, receiveUnit(l).sent]))), [note, setNote] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const attempt = useRef(null);
  const set = (l, v) => { attempt.current = null; setError(""); setTyped(x => ({ ...x, [l.ordinal]: v })); };
  const all = lines.every(l => Number(typed[l.ordinal]) === Number(receiveUnit(l).sent)), valid = lines.every(l => /^\d+(\.\d+)?$/.test(typed[l.ordinal]));
  async function save() {
    setBusy(true); setError("");
    try {
      // Kept with its key until confirmed, so a second tap after a lost answer never accepts twice.
      attempt.current = attempt.current || { key: crypto.randomUUID(), body: { action: "accept", note: [`Received by ${by}`, note.trim()].filter(Boolean).join(". "),
        lines: request.lines.map(l => ({ ordinal: l.ordinal, base_quantity: Number(l.sent_base_quantity) > 0 ? receivedBase(l, typed[l.ordinal]) : "0" })) } };
      const r = await api.signBulkStep(rid, request.id, attempt.current.body, attempt.current.key);
      if (!r?.request?.id) throw new Error("This wasn't confirmed. Try again; it can't be accepted twice.");
      attempt.current = null; onDone();
    } catch (e) { if ([400, 403, 404, 409, 422].includes(e?.response?.status)) attempt.current = null; setError(detail(e)); }
    finally { setBusy(false); }
  }
  return <div className="space-y-1" data-testid="receive">
    {lines.map(l => { const u = receiveUnit(l), n = Number(typed[l.ordinal]) || 0, sent = Number(u.sent), key = "w-[56px] h-[56px] rounded-xl border-2 border-jm-line-strong bg-jm-surface text-jm-ink-strong text-3xl leading-none disabled:opacity-30";
      return <div key={l.ordinal} className="border-t border-jm-line py-3 flex flex-wrap justify-between items-center gap-3"><span className="text-base"><b className="text-lg text-jm-ink-strong">{l.name}</b><br />Sent {u.sent} {u.unit}{l.packaging ? ` (${l.packaging})` : ""}{n < sent ? <b className="text-jm-warn">. {Math.round((sent - n) * 100) / 100} short</b> : ""}</span>
        <span className="inline-flex items-center gap-2"><button type="button" className={key} aria-label={`Less ${l.name}`} disabled={busy || n <= 0} onClick={() => set(l, tidy(Math.max(0, n - u.step)))}>−</button>
          <input aria-label={`Received ${l.name}`} inputMode="decimal" className="w-[84px] h-[56px] rounded-xl border border-jm-line-strong bg-jm-field text-jm-ink-strong text-2xl font-bold text-center" value={typed[l.ordinal]} disabled={busy}
            onChange={e => /^\d*\.?\d*$/.test(e.target.value) && Number(e.target.value || 0) <= sent && set(l, e.target.value)} />
          <button type="button" className={key} aria-label={`More ${l.name}`} disabled={busy || n >= sent} onClick={() => set(l, String(Math.min(sent, Number(tidy(n + u.step)))))}>+</button></span></div>; })}
    {!all && <label className="block text-base font-semibold text-jm-ink pt-2">What happened? (optional)<input aria-label="Receiving note" className="w-full min-h-[52px] rounded-xl border border-jm-line-strong bg-jm-field text-jm-ink-strong text-base p-3 mt-1" maxLength={500} value={note} onChange={e => { attempt.current = null; setNote(e.target.value); }} /></label>}
    {error && <p role="alert" className="rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3">{error}</p>}
    <button type="button" className={`${go} w-full !mt-3`} disabled={busy || !valid} onClick={save}>{busy ? "Saving…" : attempt.current ? "Try the same again" : all ? "It all came" : "Save what came"}</button>
  </div>;
}

export function ManagerToday({ rid, user, onOpenPrep, readApi = api }) {
  const [day, setDay] = useState(todayISO()), [epoch, setEpoch] = useState(0), [view, setView] = useState({}), [counting, setCounting] = useState(null), incoming = useRef(null);
  const store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid], tracks = prepTracks(rid).map(t => t.id), key = `${rid}|${day}|${epoch}`;
  useEffect(() => {
    let live = true;
    const put = (name, value) => live && setView(v => ({ ...(v.key === key ? v : { key }), [name]: value }));
    // Each read is checked to be this store's and this day's before it shows.
    const read = (name, go, mine) => Promise.resolve().then(go).then(data => { if (!mine(data)) throw new Error("That answer was for another store or day."); put(name, { data }); }).catch(e => put(name, { error: detail(e) }));
    setView({ key });
    read("night", () => readApi.nightCountStatus(rid, previousDay(day)), d => d?.store_id === store && Array.isArray(d.flows));
    if (maker) read("supply", () => readApi.bulkSupply(rid, weekBefore(day)), d => d?.store_id === store && Array.isArray(d.requests));
    tracks.forEach(t => read(`prep:${t}`, () => readApi.prepProgress(rid, day, t), d => d?.store_id === store && d.prep_date === day && d.track === t));
    return () => { live = false; };
  }, [key, readApi]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = view.key === key ? view : {}, parts = { night: "last night's count", ...(maker ? { supply: "Bulk deliveries" } : {}), ...Object.fromEntries(tracks.map(t => [`prep:${t}`, `${partName(t)} prep`])) };
  const problem = k => now[k]?.error || (k.startsWith("prep:") ? partFailed(now[k]?.data) : null);
  const failed = Object.keys(parts).filter(problem), waiting = Object.keys(parts).filter(k => !now[k]);
  const progress = Object.fromEntries(tracks.filter(t => now[`prep:${t}`]?.data).map(t => [t, now[`prep:${t}`].data]));
  const actions = needsAction({ night: now.night?.data, supply: now.supply?.data, progress }), refresh = () => setEpoch(n => n + 1);
  const deliveries = (now.supply?.data?.requests || []).filter(r => r.store_id === store && r.status !== "cancelled" && (r.status === "sent" || r.run_date === day));
  // Last night's count can be added to this morning; an older one is only looked at.
  const canCount = a => a.type === "count_missed" && day === todayISO();
  const act = a => canCount(a) ? setCounting({ rid, event: a.event }) : a.type === "receive" ? incoming.current?.scrollIntoView?.({ block: "start" }) : onOpenPrep?.({ rid, day, track: a.track, ...(a.sub ? { sub: a.sub } : {}) });
  const label = { receive: "Check it in", not_counted: "Open the count", flow_missing: "Open the count", not_requested: "Send it", waiting_request: "Open the Bulk sheet", blocked: "Open Bulk", no_list: "Open Prep", not_released: "Open Prep", accept: "Open the reports", check: "Take a look", short: "See the prep" };
  const summary = waiting.length ? "Checking…" : actions.length ? `${actions.length} ${actions.length === 1 ? "thing needs" : "things need"} you` : failed.length ? "Not everything could be checked" : "Nothing needs you";
  if (counting?.rid === rid) return <CountMissed rid={rid} eventId={counting.event} maker={maker ? storeName(maker) : null} onClose={saved => { setCounting(null); if (saved) refresh(); }} />;
  return <div className="space-y-4" data-testid="manager-today">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">{RESTAURANTS.find(r => r.id === rid)?.short || "Store"} today</h1>
        <p role="status" className={`text-lg font-semibold ${actions.length || failed.length ? "text-jm-warn" : waiting.length ? "text-jm-ink-2" : "text-jm-ok"}`} data-testid="today-summary">{summary}</p></div>
      <div className="flex flex-wrap gap-2"><input type="date" aria-label="Day" className="min-h-[52px] rounded-xl border border-jm-line-strong bg-jm-field text-jm-ink-strong text-base px-3" value={day} onChange={e => e.target.value && setDay(e.target.value)} />
        <button type="button" className={alt} onClick={refresh}>Refresh</button></div></div>
    {failed.map(k => <p key={k} role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">Couldn't read {parts[k]}: {problem(k)}</p>)}
    <section className={card} aria-label="Needs action"><h2 className={h2}>Needs action</h2>
      {actions.map(a => <div key={a.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid="action" data-kind={a.kind}>
        <span className="text-base max-w-[640px]"><b className="block text-lg text-jm-ink-strong">{a.title}</b>{a.detail}</span><button type="button" className={go} onClick={() => act(a.action)}>{canCount(a.action) ? "Count it now" : label[a.kind]}</button></div>)}
      {!actions.length && !waiting.length && <p className="text-base mt-2">{failed.length ? "Nothing in what could be read. Refresh to check the rest." : "You're caught up. New things show here first."}</p>}</section>
    <div className="grid gap-4 md:grid-cols-2 items-start">
      {maker && <section className={card} aria-label="Incoming Bulk" ref={incoming}><h2 className={h2}>Incoming Bulk from {storeName(maker)}</h2>
        {!now.supply ? <p role="status">Loading…</p> : now.supply.error ? null : !deliveries.length ? <p className="text-base mt-2">No Bulk delivery for this day.</p>
          : deliveries.map(r => <div key={r.id} className="mt-2"><p className="text-base mb-1"><b className={r.status === "accepted" ? "text-jm-ok" : "text-jm-warn"}>{{ requested: `${storeName(maker)} is making it`, sent: "Sent, not checked in", accepted: "Checked in" }[r.status]}</b> for {r.run_date}</p>
            {r.status === "sent" ? <Receive key={r.id} rid={rid} request={r} by={user?.name || "the signed-in manager"} onDone={refresh} />
              : r.status === "accepted" ? r.lines.filter(l => Number(l.sent_base_quantity) > 0).map(l => { const u = receiveUnit(l), got = Number(l.accepted_base_quantity) / Number(u.factor); return <p key={l.ordinal} className="border-t border-jm-line py-2 text-base"><b className="text-jm-ink-strong">{l.name}</b>: {Math.round(got * 100) / 100} of {u.sent} {u.unit}</p>; }) : null}
            {["sent", "accepted"].includes(r.status) && <div className="mt-3"><ManifestButton rid={rid} request={r} /></div>}</div>)}</section>}
      <section className={card} aria-label="Last night's count"><h2 className={h2}>Last night's count</h2>
        {!now.night ? <p role="status">Loading…</p> : (now.night.data?.flows || []).map(f => { const missed = f.count?.not_counted || [], ok = f.status === "submitted";
          return <div key={f.track} className="border-t border-jm-line mt-2 pt-2 flex justify-between gap-3 text-base"><span><b className="text-jm-ink-strong">{partName(f.track)}</b><br />{ok ? `${f.count.counted_by}, ${time(f.count.performed_at)}. ${f.count.lines} counted.` : f.items_in_scope === 0 ? "Nothing planned here." : "Nobody saved this part."}
              {missed.map(m => <span key={m.name} className="block">{m.name} {REASON_TEXT[m.reason] || "wasn't counted"}.</span>)}</span>
            <b className={ok && !missed.length ? "text-jm-ok" : f.items_in_scope === 0 && !ok ? "text-jm-ink-2" : "text-jm-warn"}>{!ok ? f.items_in_scope === 0 ? "None" : "Not counted" : missed.length ? `${missed.length} missing` : "Counted"}</b></div>; })}</section>
      <section className={card} aria-label="Prep today"><h2 className={h2}>Prep today</h2>
        {tracks.map(t => { const p = now[`prep:${t}`], d = prepDone(p?.data);
          return <div key={t} className="border-t border-jm-line mt-2 pt-2 text-base"><div className="flex justify-between items-center gap-3"><b className="text-jm-ink-strong">{partName(t)}</b><span>{!p ? "Loading…" : problem(`prep:${t}`) ? "Not read" : d ? `${d.done} of ${d.total} done` : t === "bulk" && p.data?.bulk_run?.run_day === false ? "No Bulk run today" : "No list yet"}</span></div>
            {d && <span className="block h-2 rounded-full bg-jm-line my-2 overflow-hidden" aria-hidden="true"><span className="block h-full bg-jm-ok" style={{ width: `${Math.round(d.done / d.total * 100)}%` }} /></span>}
            {d && !!d.left.length && <p className="text-jm-ink-2">Left: {d.left.join(", ")}.</p>}
            <button type="button" className={`${alt} mt-2`} aria-label={`Open ${partName(t)} prep`} onClick={() => onOpenPrep?.({ rid, day, track: t })}>Open</button></div>; })}</section>
    </div>
  </div>;
}
