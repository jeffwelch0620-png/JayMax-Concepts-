import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { isOrderEnabled } from "../lib/calc";
import { sameOrderDecimal } from "../lib/orderIntegrity";
import { useInventoryPars } from "../lib/inventoryPars";
import { isMoreThanZero, many, times } from "../lib/prepSetup";
import { useRetainedDraft } from "../lib/saveIntegrity";
import { errorText, useSave } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { OrderCycle, dayText } from "./OrderCycle";

// Plan an order (Jeff 2026-12-23, step 5 of the new screens; layout only). One supplier at a time, each item with its
// par and what was last counted beside the box. No quantity is worked out: how orders are figured waits for Jeff, Jay
// and Rudd. The same draft is saved as before (NativeOrderPlanner.js), after a look at what's on it.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", label = "text-base font-semibold text-jm-ink-strong";
const n3 = v => Number(Number(v).toFixed(3)), text = v => v == null ? "" : String(v);
export const dollars = v => Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" });
const cost = (sku, qty) => sku?.price == null || !isMoreThanZero(qty) ? null : times(qty, text(sku.price));
// What these lines come to with today's prices. missing: how many have no price.
export const estimate = lines => { const known = lines.map(l => l.cost).filter(c => c !== null); return { total: known.reduce((a, c) => a + Number(c), 0), missing: lines.length - known.length }; };

export function OrderPlanPage({ rid, items, drafts, onMade, showToast }) {
  const pars = useInventoryPars(rid), [counts, setCounts] = useState(null), [form, setForm, done, , settle] = useRetainedDraft(`order-plan:${rid}`, { qty: {}, sku: {}, note: "" }, drafts), [vendor, setVendor] = useState(null), [find, setFind] = useState(""), [only, setOnly] = useState(false), [look, setLook] = useState(null), [error, setError] = useState(""), [countError, setCountError] = useState(""), [epoch, setEpoch] = useState(0);
  const save = useSave(`order-plan:${rid}`, drafts), live = useRef(true), top = useRef(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { let on = true; setCountError(""); api.nativeOperatingSummary(rid).then(r => { if (!on) return; if (!Array.isArray(r?.items)) throw new Error("The answer wasn't complete."); setCounts(r); }).catch(e => on && setCountError(`Couldn't read the last count: ${errorText(e)}`)); return () => { on = false; }; }, [rid, epoch]);
  useEffect(() => { top.current?.scrollIntoView?.({ block: "start" }); }, [look]);
  const rows = items.filter(i => i.active !== false && isOrderEnabled(i) && i.classification === "raw").map(item => {
    const skus = item.vendorSkus.filter(s => s.available !== false && s.vendor), sku = skus.find(s => s.id === form.sku[item.itemCode]) || skus.find(s => s.preferred) || skus[0] || null, qty = form.qty[item.itemCode] || "";
    return { item, skus, sku, qty, cost: cost(sku, qty) };
  }).sort((a, b) => a.item.name.localeCompare(b.item.name));
  const vendors = [...new Set(rows.flatMap(r => r.sku ? [r.sku.vendor] : []))].sort(), picked = vendors.includes(vendor) ? vendor : vendors[0], on = v => rows.filter(r => r.sku?.vendor === v && r.qty !== ""), none = rows.filter(r => !r.sku);
  const held = vendors.find(v => save.waiting(v)) || null, frozen = !!save.busy || !!held;   // sent and not confirmed: exactly that is sent again
  const change = patch => { setError(""); save.clear(); setForm({ ...form, ...patch }); };
  const pick = v => { setLook(null); setError(""); setVendor(v); };
  function review(v) {
    const lines = on(v), wrong = lines.find(r => !isMoreThanZero(r.qty)), bare = lines.find(r => !text(r.sku.vendorSku).trim() || !r.sku.purchaseUnit);
    if (!lines.length) return setError(`Type how many of something to order from ${v} first.`);
    if (wrong) return setError(`Type ${wrong.item.name} as a number more than zero, or clear it.`);
    if (bare) return setError(`${bare.item.name} has no item number or unit from ${v}, so it can't go on an order. Set it under Items and pars.`);
    setError(""); setLook(v);
  }
  async function make(v) {
    // The one that was waiting was answered since, while another copy of this page had it: pressing again must not start another.
    if (held && !save.waiting(v)) { setLook(null); setEpoch(n => n + 1); return setError(`The ${v} order isn't waiting any more. Look under Orders before you send it again.`); }
    const lines = on(v), first = lines[0]?.sku;
    const r = await save.run(v, () => ({ body: { vendor: v, vendorId: first.vendorId || null, createdBy: api.currentSession()?.user?.email || "", note: form.note.trim(),
      lines: lines.map(x => ({ itemCode: x.item.itemCode, controlNumber: x.item.controlNumber, name: x.item.name, vendorSku: x.sku.vendorSku, qty: x.qty.trim(), purchaseUnit: x.sku.purchaseUnit, unitCost: x.sku.price == null ? null : text(x.sku.price) })) } }),
    a => api.createVersionedOrder(rid, a.body, a.key), (got, a) => { const o = got?.order; return !!o?.id && got.request_key === a.key && o.restaurantId === rid && o.status === "draft" && Number.isSafeInteger(o.orderVersion) && Array.isArray(o.lines) && o.lines.length === a.body.lines.length
      && a.body.lines.every(l => o.lines.some(x => x.itemCode === l.itemCode && x.vendorSku === l.vendorSku && x.purchaseUnit === l.purchaseUnit && sameOrderDecimal(x.qty, l.qty) && sameOrderDecimal(x.unitCost, l.unitCost))); });
    if (!r) return;
    const gone = new Set(r.order.lines.map(l => l.itemCode)), qty = Object.fromEntries(Object.entries(form.qty).filter(([c, q]) => !gone.has(c) && q !== ""));
    // settle also tells the page if it was opened again while this was on its way.
    if (Object.keys(qty).length) settle(() => true, kept => ({ ...kept, qty, note: "" })); else done(form, { qty: {}, sku: form.sku, note: "" });
    showToast?.(`The ${v} order is saved as a draft.`); if (live.current) { setLook(null); onMade?.(r.order.id); }
  }
  const parOf = code => { const p = pars.data?.items.find(x => x.code === code); return !p?.review?.confirmed ? "No par" : `Par ${n3(p.review.quantity)} ${many(p.review.quantity, p.review.source_unit)}${p.status === "confirmed" ? "" : " (needs a look)"}`; };
  const counted = counts?.countStatus === "complete" && counts.count?.count_date, had = code => { const c = counted && counts.items.find(x => x.item_code === code); return c ? `counted ${n3(c.counted_quantity)} ${many(c.counted_quantity, c.counted_unit)}` : counted ? "not in the last count" : ""; };
  const head = <div ref={top} className="scroll-mt-32 flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Plan an order</h1><p className="text-base text-jm-ink-2">Type how many to order. Pars and the last count are there to check against; the app doesn't pick a number for you.</p></div>
    <button type="button" className={alt} disabled={frozen} onClick={() => { setEpoch(n => n + 1); pars.refresh(); }}>Refresh</button></div>;
  const trouble = error || save.error?.text, words = trouble && <p role="alert" className={bad}>{trouble}</p>;
  if (look || held) {
    // While a save is unconfirmed this shows what was sent, not what's in the boxes now.
    const v = held || look, sent = held && save.waiting(v).body, lines = sent ? sent.lines.map(l => ({ name: l.name, qty: l.qty, unit: l.purchaseUnit, price: l.unitCost, cost: l.unitCost == null ? null : times(l.qty, l.unitCost) })) : on(v).map(r => ({ name: r.item.name, qty: r.qty.trim(), unit: r.sku.purchaseUnit, price: r.sku.price, cost: r.cost })), sum = estimate(lines);
    return <div className="space-y-4" data-testid="order-plan-page">{head}
      <section className={`${card} p-5 border-2 !border-jm-accent`} aria-label={`${v} order`}><h2 className={h2}>Your {v} order</h2>
        {lines.map((l, i) => <div key={i} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between gap-3 text-lg"><b className="text-jm-ink-strong">{l.name}</b><span className="text-jm-ink">{n3(l.qty)} {many(l.qty, l.unit)}{l.cost === null ? ", no price" : `, ${dollars(l.cost)}`}</span></div>)}
        <p className="border-t border-jm-line mt-3 pt-3 text-lg font-bold text-jm-ink-strong">About {dollars(sum.total)}{sum.missing ? ` plus ${sum.missing === 1 ? "1 item" : `${sum.missing} items`} with no price` : ""}</p><p className="text-base text-jm-ink-2">At the prices saved for each item. The invoice decides what it costs.</p>
        <label className={`${label} block mt-3`}>A note, if it helps<input aria-label="Order note" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} maxLength={2000} value={sent ? sent.note : form.note} disabled={frozen} onChange={e => change({ note: e.target.value })} /></label>
        <div className="mt-4 space-y-3">{words}<div className="flex flex-wrap gap-3"><button type="button" className={go} disabled={!!save.busy} onClick={() => make(v)}>{save.busy ? "Saving…" : held ? "Send the same order again" : "Save this order as a draft"}</button>{!held && <button type="button" className={alt} disabled={!!save.busy} onClick={() => setLook(null)}>Change it</button>}</div>
          <p className="text-base text-jm-ink-2">{held && !save.busy ? "No answer came back for this order. Sending it again can't make a second one." : "Nothing goes to the supplier. The draft waits under Orders, where it's sent for approval."}</p></div></section></div>;
  }
  const q = find.trim().toLowerCase(), mine = rows.filter(r => r.sku?.vendor === picked && (!only || r.qty !== "") && (!q || [r.item.name, r.sku.vendorSku].some(t => text(t).toLowerCase().includes(q)))), started = on(picked), sum = estimate(started);
  return <div className="space-y-4" data-testid="order-plan-page">{head}<OrderCycle rid={rid} epoch={epoch} />
    {pars.error && <p role="alert" className={note}>Couldn't read the pars: {pars.error}</p>}{countError && <p role="alert" className={note}>{countError}</p>}
    {!vendors.length ? <p className="text-base">Nothing is set to be ordered yet. Turn on "Order it" and add a supplier under Items and pars.</p> : <>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Supplier">{vendors.map(v => { const n = on(v).length; return <button key={v} type="button" aria-pressed={v === picked} className={v === picked ? go : `${alt} min-h-[60px]`} onClick={() => pick(v)}>{v}{n ? ` (${n})` : ""}</button>; })}</div>
      <section className={`${card} p-5`} aria-label={`Items from ${picked}`}><div className="flex flex-wrap items-end gap-3"><label className={`${label} grow`}>Find an item<input aria-label="Find an item" placeholder="Name or item number" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} value={find} onChange={e => setFind(e.target.value)} /></label><label className="flex items-center gap-3 text-base font-semibold text-jm-ink-strong min-h-[52px]"><input type="checkbox" aria-label="Only what I'm ordering" className="w-6 h-6" checked={only} onChange={e => setOnly(e.target.checked)} />Only what I'm ordering</label></div>
        <p className="text-base text-jm-ink-2 mt-2">{counted ? `Last full count: ${dayText(counts.count.count_date)}. It isn't what's on hand now.` : counts ? "There's no finished item count to check against." : countError ? "" : "Loading the last count…"}</p>
        {mine.map(r => { const c = r.item.itemCode, facts = [pars.data ? parOf(c) : "", had(c)].filter(Boolean).join(", "), unit = r.sku.purchaseUnit; return <div key={c} data-testid={`plan-${r.item.controlNumber}`} className={`border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3 ${r.qty !== "" ? "bg-jm-accent-soft -mx-3 px-3 rounded-xl" : ""}`}>
          <div className="min-w-0"><b className="block text-lg text-jm-ink-strong">{r.item.name}</b><span className="block text-base text-jm-ink">{facts}</span><span className="block text-base text-jm-ink-2">{r.sku.packDescription ? `${r.sku.packDescription}. ` : ""}{r.sku.price == null ? "No price" : `${dollars(r.sku.price)} a ${unit}`}</span></div>
          <div className="flex flex-wrap items-center gap-3">{r.skus.length > 1 && <select aria-label={`Supplier for ${r.item.name}`} className={`${box} min-h-[52px]`} value={r.sku.id} onChange={e => change({ sku: { ...form.sku, [c]: e.target.value }, qty: { ...form.qty, [c]: "" } })}>{r.skus.map(s => <option key={s.id} value={s.id}>{s.vendor}{s.vendorSku ? ` ${s.vendorSku}` : ""}, {s.purchaseUnit}</option>)}</select>}
            <label className="flex items-center gap-2 text-lg text-jm-ink-strong"><input aria-label={`How many ${r.item.name}`} inputMode="decimal" className={`${box} w-24 min-h-[56px] text-center text-xl font-bold`} value={r.qty} disabled={!unit} onChange={e => change({ qty: { ...form.qty, [c]: e.target.value } })} />{many(r.qty || 2, unit)}</label></div></div>; })}
        {!mine.length && <p className="text-base mt-3">Nothing matches.</p>}</section>
      {!!none.length && <p className={note}>No supplier to buy {none.length === 1 ? "this" : "these"} from: {none.map(r => r.item.name).join(", ")}. Set one under Items and pars.</p>}
      <section className={`${card} p-5 flex flex-wrap justify-between items-center gap-3`} aria-label="This order"><p className="text-lg text-jm-ink-strong"><b>{picked}: {started.length === 1 ? "1 item" : `${started.length} items`}</b>{started.length ? `, about ${dollars(sum.total)}${sum.missing ? `, ${sum.missing} with no price` : ""}` : ""}</p><button type="button" className={go} disabled={!started.length} onClick={() => review(picked)}>Look over the {picked} order</button>{words && <div className="w-full">{words}</div>}</section></>}
  </div>;
}
