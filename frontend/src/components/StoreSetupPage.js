import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { canonicalStoreId } from "../lib/purchaseContract";
import { errorText } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { LoadForecast } from "./BulkForecast";
import { BulkParMode } from "./BulkParMode";
import { OrderScheduleEditor } from "./OrderScheduleEditor";

// Store setup (Jeff 2026-12-22, step 4 of the new screens): "Count areas, stations and order days." Each setting with
// what it's set to now. Areas, order days and how Bulk pars work change here; the rest opens the page that has it.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function StoreSetupPage({ rid, items, areas, onSaveAreas, onRefresh, onOpen, pages, drafts, showToast }) {
  const [calendar, setCalendar] = useState(null), [error, setError] = useState(""), [said, setSaid] = useState(""), [busy, setBusy] = useState(false), [form, setForm] = useState(null), reads = useRef(0), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function load() {
    const n = ++reads.current; if (!api.orderWorkflowEnabled) return;
    try { const v = await api.orderCalendar(rid); if (!live.current || n !== reads.current) return; if (v?.store_id !== canonicalStoreId(rid)) throw new Error("That answer was for another store. Refresh."); setCalendar(v); }
    catch (e) { if (live.current && n === reads.current) setCalendar(c => ({ ...(c?.store_id === canonicalStoreId(rid) ? c : {}), error: errorText(e) })); }
  }
  useEffect(() => { load(); }, [rid]); // eslint-disable-line react-hooks/exhaustive-deps
  async function saveAreas(next, text) {
    setBusy(true); setError(""); setSaid("");
    // The list is saved whole, so it's read again first: an area someone else added isn't lost.
    try {
      const now = await onRefresh(); if (!now) throw new Error("Couldn't read the areas saved now. Try again.");
      const list = next(now.areas || [], now.items || []); if (typeof list === "string") throw new Error(list);
      const r = list ? await onSaveAreas(list, now.revision) : { ok: true, revision: 0 };
      if (!r || r.ok === false || !Number.isSafeInteger(r.revision)) throw new Error(r?.errorMessage || "That save wasn't confirmed. Refresh to see whether it landed.");
      if (live.current) { setSaid(text); setForm(null); }
    } catch (e) { if (live.current) setError(/network error|timeout/i.test(errorText(e)) ? "No answer came back. Refresh to see whether it was saved before you try again." : errorText(e)); } finally { if (live.current) setBusy(false); }
  }
  const add = () => { const name = form.name.trim(), prefix = form.prefix.trim().toUpperCase(); if (!name || prefix.length < 2) { setError("Type the area's name and two or three letters for its item numbers."); return; }
    saveAreas(list => { const had = list.find(a => a.name.toLowerCase() === name.toLowerCase()); if (had) return had.prefix === prefix ? null : `${had.name} is on the list already.`; const twin = list.find(a => a.prefix === prefix); return twin ? `${twin.name} already uses ${prefix}. Pick other letters.` : [...list, { name, prefix }]; }, `${name} is added.`); };
  const kept = name => items.filter(i => i.storageArea === name).length, schedule = calendar?.schedule, vendor = id => schedule?.vendors?.find(v => v.id === id)?.name || id;
  const jump = (id, title, text, button) => pages.includes(id) && <div className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3"><div><b className="block text-lg text-jm-ink-strong">{title}</b><span className="text-base text-jm-ink-2">{text}</span></div><button type="button" className={alt} onClick={() => onOpen(id)}>{button}</button></div>;
  return <div className="space-y-4" data-testid="store-setup-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Store setup</h1><p className="text-base text-jm-ink-2">Storage areas, order days and how this store's lists work.</p></div><button type="button" className={alt} disabled={busy} onClick={() => { setError(""); setSaid(""); onRefresh(); load(); }}>Refresh</button></div>
    {error && <p role="alert" className={bad}>{error}</p>}{said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}
    <section className={card + " p-5"} aria-label="Storage areas"><h2 className={h2}>Storage areas</h2><p className="text-base text-jm-ink-2">Where bought items are kept. The item count walks them one at a time.</p>
      {areas.map(a => { const n = kept(a.name); return <div key={a.name} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3"><div><b className="text-lg text-jm-ink-strong">{a.name}</b> <span className="text-base text-jm-ink-2">{n === 1 ? "1 item" : `${n} items`}{a.prefix ? `, item numbers start with ${a.prefix}` : ""}</span></div>{!n && <button type="button" className={alt} disabled={busy} aria-label={`Take off ${a.name}`} onClick={() => saveAreas((list, now) => now.some(i => i.storageArea === a.name) ? `Something is kept in ${a.name} now, so it stays.` : list.some(x => x.name === a.name) ? list.filter(x => x.name !== a.name) : null, `${a.name} is off the list.`)}>Take off</button>}</div>; })}
      {form ? <div className="rounded-xl bg-jm-surface-2 p-4 mt-3 flex flex-wrap items-end gap-3"><label className="text-base font-semibold text-jm-ink-strong">Area<input aria-label="New area" className={`${box} block min-h-[52px] mt-1 font-normal`} maxLength={60} value={form.name} disabled={busy} onChange={e => setForm({ ...form, name: e.target.value })} /></label><label className="text-base font-semibold text-jm-ink-strong">Letters for its item numbers<input aria-label="Letters for its item numbers" className={`${box} block w-28 min-h-[52px] mt-1 font-normal`} maxLength={3} value={form.prefix} disabled={busy} onChange={e => setForm({ ...form, prefix: e.target.value.replace(/[^a-z]/gi, "").toUpperCase() })} /></label><button type="button" className={go} disabled={busy} onClick={add}>Add it</button><button type="button" className={alt} disabled={busy} onClick={() => { setForm(null); setError(""); }}>Cancel</button></div>
        : <button type="button" className={`${alt} mt-3`} disabled={busy} onClick={() => { setForm({ name: "", prefix: "" }); setSaid(""); }}>Add an area</button>}</section>
    {api.orderWorkflowEnabled && <section className={card + " p-5"} aria-label="Order days"><h2 className={h2}>Order days</h2>
      {!calendar ? <p role="status">Loading the order days…</p> : calendar.error && !calendar.store_id ? <p role="alert" className={bad}>Couldn't read the order days: {calendar.error}</p> : !calendar.installed || !schedule?.ready ? <p className="text-base">Order days aren't set up on this server yet.</p> : <>{calendar.error && <p role="alert" className={bad}>Couldn't read the order days again: {calendar.error}. What's below may be out of date.</p>}
        {schedule.days.map(d => <p key={d.order_weekday} className="border-t border-jm-line mt-3 pt-3 text-base"><b className="text-lg text-jm-ink-strong">{WEEK[d.order_weekday]}</b>: count by {d.count_due_label}, order by {d.order_due_label}, delivered {WEEK[d.delivery_weekday]}. {d.vendor_ids.map(vendor).join(", ")}</p>)}{!schedule.days.length && <p className="text-base mt-2">No order days yet.</p>}
        <div className="jm-big mt-3"><OrderScheduleEditor rid={rid} schedule={schedule} onChanged={load} /></div></>}</section>}
    {api.prepPlanningEnabled && <section className={card + " p-5"} aria-label="How Bulk pars work"><h2 className={h2}>How Bulk pars work</h2><div className="jm-big mt-2"><BulkParMode rid={rid} drafts={drafts} showToast={showToast} /></div></section>}
    {api.prepPlanningEnabled && <section className={card + " p-5"} aria-label="Bulk amounts from sales"><h2 className={h2}>Bulk amounts from sales</h2><LoadForecast rid={rid} drafts={drafts} /></section>}
    <section className={card + " p-5"} aria-label="Set on its own page"><h2 className={h2}>Set on its own page</h2>
      {jump("nightCount", "Night count areas", "Which rooms the closer walks, and what's in each.", "Open Nightly count")}{jump("counts", "Item count list and walk order", "What's on the item count, and the order you walk it.", "Open Item count")}{jump("stations", "Which station makes each item", "Where work goes when nobody is named on it.", "Open Stations")}{jump("prepItems", "Batch sizes, containers and prep pars", "One page per prep item.", "Open Prep items")}</section>
  </div>;
}
