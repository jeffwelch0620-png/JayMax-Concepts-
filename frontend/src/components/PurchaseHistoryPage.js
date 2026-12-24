import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { amountText } from "../lib/prepSetup";
import { errorText } from "../lib/useSave";
import { alt, box, card } from "./BulkPrepSheetNew";
import { dayText } from "./OrderCycle";
import { dollars } from "./OrderPlanPage";

// Purchase history (Jeff 2026-12-23, step 5 of the new screens; layout only): what was bought and put on the record, one
// card for each invoice. The same read as NativePurchaseHistory.js. A correction shows as what was taken back and what
// replaced it, so the lines still add up to what food cost uses.
const KIND = { reversal: "Taken back by a correction", replacement: "Put right by a correction" }, SHOWN = 20;
const signed = (v, unit) => v == null || !unit ? "" : `${Number(v) < 0 ? "−" : ""}${amountText(String(v).replace(/^[+-]/, ""), unit)}`;

export function PurchaseHistoryPage({ rid, onOpen }) {
  const [rows, setRows] = useState(null), [error, setError] = useState(""), [find, setFind] = useState(""), [epoch, setEpoch] = useState(0), [shown, setShown] = useState(SHOWN), [vendors, setVendors] = useState([]);
  useEffect(() => {
    let live = true; setRows(null); setError("");
    Promise.resolve().then(() => api.purchaseHistory(rid)).then(r => { if (!Array.isArray(r) || r.some(x => !x.line_id || !x.mapping_id || x.base_quantity == null || x.inventory_cost_amount == null)) throw new Error("The answer wasn't complete."); if (live) setRows(r); }).catch(e => live && setError(`Couldn't read what was bought: ${errorText(e)}`));
    return () => { live = false; };
  }, [rid, epoch]);
  useEffect(() => { let live = true; Promise.resolve().then(() => api.purchaseVendors(rid)).then(v => live && Array.isArray(v) && setVendors(v)).catch(() => {}); return () => { live = false; }; }, [rid]);   // only for their names
  const vendor = id => vendors.find(v => v.id === id)?.name || id, q = find.trim().toLowerCase(), hit = r => !q || [r.item_code, r.description_snapshot, vendor(r.vendor_id), r.document_number].some(v => String(v || "").toLowerCase().includes(q)), groups = new Map();
  for (const r of (rows || []).filter(hit)) { const k = r.document_id || `${r.vendor_id}|${r.document_number}`; groups.set(k, [...(groups.get(k) || []), r]); }
  const newest = list => list.map(r => r.inventory_record_date || "").sort().at(-1), all = [...groups.entries()].sort(([, a], [, b]) => newest(b).localeCompare(newest(a)));
  const total = list => list.reduce((n, r) => n + Number(r.inventory_cost_amount), 0);
  return <div className="space-y-4" data-testid="purchase-history-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Purchase history</h1><p className="text-base text-jm-ink-2">Food that was bought and put on the record, by invoice. Fees and tax aren't in these amounts.</p></div>
      <span className="flex flex-wrap gap-2"><button type="button" className={alt} onClick={() => setEpoch(n => n + 1)}>Refresh</button><button type="button" className={alt} onClick={() => onOpen("invoices")}>Invoices</button></span></div>
    <label className="block text-base font-semibold text-jm-ink-strong">Find an item, supplier or invoice<input aria-label="Find a purchase" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} value={find} onChange={e => { setFind(e.target.value); setShown(SHOWN); }} /></label>
    {error ? <div role="alert" className="rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base flex flex-wrap justify-between items-center gap-3"><span>{error}</span><button type="button" className={alt} onClick={() => setEpoch(n => n + 1)}>Try again</button></div>
      : !rows ? <p role="status" className="text-base">Loading…</p> : !all.length ? <p className="text-base">{rows.length ? "Nothing matches." : "Nothing has been put on the record yet."}</p> : <>
        {all.slice(0, shown).map(([k, list]) => <section key={k} className={`${card} p-5`} aria-label={`Invoice ${list[0].document_number}`}><div className="flex flex-wrap justify-between gap-3"><h2 className="font-display text-2xl font-bold text-jm-ink-strong">{vendor(list[0].vendor_id)} {list[0].document_type === "credit" ? "credit " : ""}{list[0].document_number}</h2><b className="text-xl text-jm-ink-strong">{dollars(total(list))}</b></div>
          {q && <p className="text-base text-jm-ink-2">Only the lines that match, and what they add up to.</p>}
          {list.map(r => <div key={r.fact_id || `${r.line_id}:${r.mapping_id}`} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between gap-3 text-base"><span className="min-w-0"><b className="block text-lg text-jm-ink-strong">{r.description_snapshot || r.item_code}</b><span className="text-jm-ink-2">{[r.inventory_record_date ? dayText(String(r.inventory_record_date).slice(0, 10)) : "No arrival day", r.item_code ? signed(r.base_quantity, r.base_unit) : "not matched to an item"].filter(Boolean).join(", ")}</span>{KIND[r.fact_kind] && <span className="block text-jm-warn font-semibold">{KIND[r.fact_kind]}</span>}</span><b className="text-lg text-jm-ink-strong">{dollars(r.inventory_cost_amount)}</b></div>)}</section>)}
        {all.length > shown && <button type="button" className={alt} onClick={() => setShown(shown + SHOWN)}>Show {Math.min(SHOWN, all.length - shown)} more</button>}</>}
  </div>;
}
