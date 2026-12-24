import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { canonicalStoreId } from "../lib/purchaseContract";
import { asDate } from "../lib/prepList";
import { errorText, useSave } from "../lib/useSave";
import { alt, box, card } from "./BulkPrepSheetNew";

// The next order day on the buying pages (Jeff 2026-12-23, step 5 of the new screens): when the count and the orders
// are due, what's done, and what's on its way. The same reminder as OrderCalendar.js, in the new look. It never stops a
// count or an order. Order days themselves are changed under Store setup.
const WORD = { due: "not done yet", overdue: "past due", done: "done", late: "done late", upcoming: "not due yet" };
const TONE = { due: "text-jm-warn", overdue: "text-jm-bad", done: "text-jm-ok", late: "text-jm-warn", upcoming: "text-jm-ink-2" };
export const dayText = d => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });

// A moment, as the day it was here. A date with no time in it is already a day.
export const dayOf = at => { const d = asDate(at); return !at || Number.isNaN(d.getTime()) ? "" : dayText(d.toLocaleDateString("en-CA")); };

export function OrderCycle({ rid, epoch = 0, onRead }) {
  const [view, setView] = useState(null), [error, setError] = useState(""), [reason, setReason] = useState(""), reads = useRef(0), live = useRef(true), save = useSave(`late-count:${rid}`), tell = useRef(onRead); tell.current = onRead;
  async function load() {
    const n = ++reads.current;
    try { const v = await api.orderCalendar(rid); if (!live.current || n !== reads.current) return; if (v?.store_id !== canonicalStoreId(rid)) throw new Error("That answer was for another store."); setView(v); setError(""); tell.current?.(v); }
    catch (e) { if (live.current && n === reads.current) { setView(null); setError(`Couldn't read the order days: ${errorText(e)}`); } }
  }
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [rid, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base">{error}</p>;
  if (!view || !view.installed) return null;
  const cal = view.calendar, coming = view.on_order || [];
  async function late() { const text = reason.trim(); if (await save.run("late", () => ({ body: { cycle_date: cal.cycle_date, reason: text } }), a => api.recordLateCount(rid, a.body, a.key), r => !!r?.note, text)) { setReason(""); load(); } }
  return <section className={`${card} p-5`} aria-label="Order days">
    {cal ? <><h2 className="font-display text-2xl font-bold text-jm-ink-strong">{cal.cycle_date === cal.today ? "Order day is today" : `Next order: ${dayText(cal.cycle_date)}`}</h2>
      <p className="text-base text-jm-ink-2">Count by {cal.count_due_label}, order by {cal.order_due_label}. It's delivered {dayText(cal.delivery_date)}.{cal.moved_from ? ` Moved from ${dayText(cal.moved_from)}.` : ""}</p>
      <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-base text-jm-ink"><li>Count: <b className={TONE[cal.count.status]}>{WORD[cal.count.status]}</b></li>{cal.vendors.map(v => <li key={v.vendor_id}>{v.name}: <b className={TONE[v.status]}>{WORD[v.status]}</b>{v.drafts > 0 && !["done", "late"].includes(v.status) ? `, ${v.drafts === 1 ? "1 draft" : `${v.drafts} drafts`} not sent for approval` : ""}</li>)}</ul>
      {cal.count.needs_reason && <div className="mt-3 flex flex-wrap items-end gap-2"><label className="text-base font-semibold text-jm-ink-strong grow">Why is the count late?<input aria-label="Why the count is late" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} maxLength={500} value={reason} disabled={!!save.busy} onChange={e => setReason(e.target.value)} /></label><button type="button" className={alt} disabled={!!save.busy || !reason.trim()} onClick={late}>{save.busy ? "Saving…" : "Save the reason"}</button></div>}
      {save.error && <p role="alert" className="text-base text-jm-bad font-semibold mt-2">{save.error.text}</p>}
      {(cal.notes || []).map((n, i) => <p key={i} className="text-base text-jm-ink-2 mt-1">{n.kind === "count_late" ? "Late count" : `Late ${cal.vendors.find(v => v.vendor_id === n.vendor_id)?.name || ""} order`}: {n.reason}</p>)}</>
      : <p className="text-base">No order days are set for this store. An owner sets them under Store setup.</p>}
    {!!coming.length && <div className="border-t border-jm-line mt-3 pt-3"><b className="text-base text-jm-ink-strong">Ordered, not received yet</b>{coming.map(o => <p key={o.ref} className="text-base text-jm-ink">{o.vendor_name}{o.status === "approved" ? ", approved but not placed yet" : ""}{o.expected_delivery ? `, due ${dayText(o.expected_delivery)}` : ", no delivery day known"}{o.maybe_counted && <span className="block text-jm-warn font-semibold">The count on {dayText(o.latest_count_date)} may already have this delivery in it. Check it in so it isn't counted twice.</span>}</p>)}</div>}
  </section>;
}
