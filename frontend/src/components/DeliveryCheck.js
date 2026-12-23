import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { amountText, many } from "../lib/prepSetup";
import { errorText, useSave } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { NativeOrderReconciliation } from "./NativeOrderReconciliation";
import { dayOf, dayText } from "./OrderCycle";

// Checking in a delivery (Jeff 2026-12-23, step 5 of the new screens; layout only). A posted invoice is matched to the
// order it came from and the two are compared. It never adds stock or cost: the invoice already did. The same review
// and link as NativeOrderReceiving.js. An invoice that was corrected afterwards is compared again in the older form.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", soft = "text-base text-jm-ink-2";
const EXTRA = "extra", zero = v => Number(v) === 0;
const receipts = doc => (doc?.currentMappings || []).filter(m => m.classification === "food" && m.movement_kind === "receipt");
const against = r => zero(r.differenceBase) ? "as ordered" : `${amountText(String(r.differenceBase).replace(/^[+-]/, ""), r.baseUnit)} ${String(r.differenceBase).startsWith("-") ? "short" : "over"}`;
const Compared = ({ rows }) => rows.map(r => <div key={r.po_line_id} className="border-t border-jm-line mt-2 pt-2 flex flex-wrap justify-between gap-3 text-base"><span><b className="text-jm-ink-strong">{r.name}</b><span className="block text-jm-ink-2">Ordered {amountText(r.orderedBaseQuantity, r.baseUnit)}, received {amountText(r.receivedBase, r.baseUnit)}</span></span><b className={zero(r.differenceBase) ? "text-jm-ok" : "text-jm-warn"}>{against(r)}</b></div>);

export function DeliveryCheck({ rid, orderRef, drafts, canCheckIn = true, onSaved, onOpen }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [invoice, setInvoice] = useState(""), [doc, setDoc] = useState(null), [match, setMatch] = useState({}), [all, setAll] = useState(null), [note, setNote] = useState(""), [plan, setPlan] = useState(null), [busy, setBusy] = useState(false), [again, setAgain] = useState(null);
  const live = useRef(true), reads = useRef(0), save = useSave(`delivery:${rid}:${orderRef}`, drafts);
  async function load(why = "") {
    const n = ++reads.current; setError(why);
    try { const d = await api.nativeOrderReceiptSetup(rid, orderRef); if (!live.current || n !== reads.current) return; if (d?.order?.ref !== orderRef || !Array.isArray(d.invoices) || !Array.isArray(d.history) || !Array.isArray(d.lines)) throw new Error("The answer wasn't complete."); if (d.order.status === "received") save.forget("link"); setData(d); }
    catch (e) { if (live.current && n === reads.current) setError(`Couldn't read this delivery: ${errorText(e)}`); }
  }
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [rid, orderRef]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = () => { setInvoice(""); setDoc(null); setMatch({}); setAll(null); setPlan(null); setError(""); save.clear(); };
  async function pick(id) {
    fresh(); setInvoice(id); if (!id) return; const n = ++reads.current; setBusy(true);
    try {
      const d = await api.purchaseFileDocument(rid, id); if (!live.current || n !== reads.current) return;
      if (d?.id !== id || !Array.isArray(d.currentMappings) || !Array.isArray(d.lines)) throw new Error("That invoice couldn't be read.");
      // One line of this order for the item is the match to look at; with none it isn't on the order; with more the person picks.
      setDoc(d); setMatch(Object.fromEntries(receipts(d).map(m => { const same = data.lines.filter(l => l.item_code === m.item_code); return [m.line_id, same.length === 1 ? same[0].id : same.length ? "" : EXTRA]; })));
    } catch (e) { if (live.current && n === reads.current) { setError(errorText(e)); setInvoice(""); } }
    finally { if (live.current) setBusy(false); }
  }
  const lines = receipts(doc), number = data?.invoices.find(i => i.document_version_id === invoice)?.document_number, open = lines.find(m => !match[m.line_id]), off = !!plan?.comparison.some(r => !zero(r.differenceBase)) || Object.values(match).includes(EXTRA), text = note.trim();
  async function compare() {
    if (open) return setError(`Say which ordered item ${named(open)} is.`);
    if (all === null) return setError("Say whether more of this order is still coming.");
    setBusy(true); setError("");
    try {
      const body = { document_version_id: invoice, lines: lines.map(m => ({ source_line_id: m.line_id, po_line_id: match[m.line_id] === EXTRA ? null : match[m.line_id], verified: true })), complete_order: all, variances_reviewed: true, note: text || `Compared with invoice ${number}` };
      const r = await api.previewNativeOrderReceipt(rid, orderRef, body); if (!live.current) return;
      if (!r?.planHash || !Array.isArray(r.comparison) || !Array.isArray(r.receiptLines) || !Array.isArray(r.blocks) || !r.review || r.poRef !== orderRef) throw new Error("The comparison wasn't complete. Try again.");
      setPlan(r);
    } catch (e) { if (live.current) setError(errorText(e)); }
    finally { if (live.current) setBusy(false); }
  }
  async function confirm() {
    const r = await save.run("link", () => ({ body: { ...plan.review, expected_plan_hash: plan.planHash } }), a => api.linkNativeOrderReceipt(rid, orderRef, a.body, a.key), (got, a) => !!got?.receipt?.id && got.receipt.reviewed_plan?.planHash === a.body.expected_plan_hash && got.receipt.reviewed_plan?.poRef === orderRef, plan.planHash);
    if (r) { onSaved?.(r); if (live.current) { fresh(); load(); } } else if (save.status() === 409 && live.current) { setPlan(null); setInvoice(""); setDoc(null); setMatch({}); setAll(null); load("Something changed since you compared them, so it isn't checked in. Pick the invoice again."); }
  }
  const named = m => doc?.lines.find(l => l.id === m.line_id)?.description_snapshot || data?.lines.find(l => l.item_code === m.item_code)?.name || m.item_code;
  const choice = (value, label) => <button type="button" className={`${alt} ${all === value ? "!bg-jm-accent !text-jm-on-accent" : ""}`} aria-pressed={all === value} disabled={busy} onClick={() => { setAll(value); setError(""); }}>{label}</button>;
  if (!data) return error ? <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>{error}</span><button type="button" className={alt} onClick={() => load()}>Try again</button></div> : <p role="status" className="text-base">Loading the delivery…</p>;
  const taking = canCheckIn && ["sent", "receiving"].includes(data.order.status), stale = data.history.some(h => h.stale);
  return <section className={`${card} p-5 space-y-3`} aria-label="Delivery"><h2 className={h2}>{taking ? "Check in the delivery" : "What was delivered"}</h2>
    {data.history.map(h => <div key={h.id} className="border-t border-jm-line pt-3"><b className="text-base text-jm-ink-strong">Checked in {dayOf(h.confirmed_at)}{h.note ? `: ${h.note}` : ""}</b><Compared rows={h.reviewed_plan.comparison} />
      {(h.reconciliations || []).map(n => <p key={n.id} className={soft}>Compared again {dayOf(n.confirmed_at)}, after the invoice was corrected{n.note ? `: ${n.note}` : ""}. Received then: {n.reviewed_plan.receiptLines.map(l => amountText(l.base_quantity, l.base_unit)).join(", ") || "no food"}.</p>)}
      {h.stale && <div className={`${warn} mt-2 flex flex-wrap justify-between items-center gap-3`}><span>The invoice was corrected after this, so these numbers may be wrong.</span>{canCheckIn && data.reconciliationReady && !again && <button type="button" className={alt} onClick={() => setAgain(h.id)}>Compare again</button>}</div>}</div>)}
    {again && <div className="jm-big"><NativeOrderReconciliation key={again} restaurantId={rid} orderRef={orderRef} receiptId={again} onClose={() => { setAgain(null); load(); }} onSaved={async r => { await load(); onSaved?.(r); }} /></div>}
    {taking && !again && (stale ? <p className="text-base">Compare the corrected invoice first. Then the next delivery can be checked in.</p> : plan ? <div className="space-y-3">
      <h3 className="text-lg font-bold text-jm-ink-strong">Invoice {number} against this order</h3><Compared rows={plan.comparison} />
      {lines.filter(m => match[m.line_id] === EXTRA).map(m => <p key={m.line_id} className="text-base text-jm-warn font-semibold">{named(m)}: on the invoice, not on this order.</p>)}
      {plan.blocks.map(b => <p key={b} role="alert" className={bad}>{b}</p>)}
      {plan.review.complete_order === false ? <p className={soft}>The order stays open for the rest.</p> : <p className={soft}>The order is finished once you check this in.</p>}
      {off && !text && <p className={warn}>It isn't all as ordered. Go back and say what happened, so it can be checked in.</p>}
      {(error || save.error) && <p role="alert" className={bad}>{error || save.error.text}</p>}
      <div className="flex flex-wrap gap-3"><button type="button" className={go} disabled={!!save.busy || plan.status !== "ready" || (off && !text)} onClick={confirm}>{save.busy ? "Saving…" : "Check it in"}</button><button type="button" className={alt} disabled={!!save.busy || save.waiting("link")?.what === plan.planHash} onClick={() => { setPlan(null); save.clear(); }}>Go back</button></div>
    </div> : !data.invoices.length ? <div className="flex flex-wrap justify-between items-center gap-3"><p className="text-base">There's no posted invoice from {data.order.vendor_name || "this supplier"} to check it against. Post the invoice first.</p>{onOpen && <button type="button" className={go} onClick={() => onOpen("invoices")}>Open Invoices</button>}</div> : <div className="space-y-3">
      <label className="block text-base font-semibold text-jm-ink-strong">Which invoice came with it?<select aria-label="Invoice for this delivery" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} value={invoice} disabled={busy} onChange={e => pick(e.target.value)}><option value="">Pick a posted invoice</option>{data.invoices.map(i => <option key={i.document_version_id} value={i.document_version_id}>{i.document_number}</option>)}</select></label>
      {lines.map(m => { const same = data.lines.filter(l => l.item_code === m.item_code); return <div key={m.line_id} className="border-t border-jm-line pt-3 flex flex-wrap justify-between items-center gap-3 text-base"><span><b className="block text-lg text-jm-ink-strong">{named(m)}</b>{amountText(m.base_quantity, m.base_unit)} received {dayText(m.inventory_record_date)}</span>
        {same.length ? <select aria-label={`Ordered item for ${named(m)}`} className={`${box} min-h-[52px]`} value={match[m.line_id] || ""} disabled={busy} onChange={e => { setMatch({ ...match, [m.line_id]: e.target.value }); setError(""); }}><option value="" disabled>Pick the ordered item</option>{same.map(l => <option key={l.id} value={l.id}>{l.name}, ordered {Number(l.qty)} {many(l.qty, l.unit)}</option>)}<option value={EXTRA}>Not on this order</option></select> : <b className="text-jm-warn">Not on this order</b>}</div>; })}
      {doc && !lines.length && <p className={warn}>This invoice has no food on it, so there's nothing to check in.</p>}
      {!!lines.length && <><div className="border-t border-jm-line pt-3"><b className="block text-base text-jm-ink-strong mb-2">Is more of this order still coming?</b><div className="flex flex-wrap gap-3" role="group" aria-label="Is more still coming">{choice(true, "No, that's all of it")}{choice(false, "Yes, more is coming")}</div></div>
        <label className="block text-base font-semibold text-jm-ink-strong">Anything short, extra or damaged?<input aria-label="What happened with the delivery" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} maxLength={2000} value={note} disabled={busy} onChange={e => setNote(e.target.value)} /></label>
        <button type="button" className={go} disabled={busy} onClick={compare}>{busy ? "Comparing…" : "Compare with the order"}</button></>}
    </div>)}
    {error && !(taking && !again && plan) && <p role="alert" className={bad}>{error}</p>}
  </section>;
}
