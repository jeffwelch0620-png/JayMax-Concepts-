import React, { useEffect, useRef, useState } from "react";
import { amountText, isMoreThanZero, isZeroOrMore, many, times, unitName } from "../lib/prepSetup";
import { PURCHASE_BASE_UNITS } from "../lib/purchaseContract";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { InventoryUnitSetup } from "./InventoryUnitSetup";
import { ManualPurchaseEntry } from "./ManualPurchaseEntry";
import { dayOf, dayText } from "./OrderCycle";
import { dollars } from "./OrderPlanPage";
import { InvoiceRecovery, InvoiceSource, PurchaseCorrectionReview, SavedPurchase, usePurchaseInvoices, usePurchaseReview } from "./PurchaseImportsTab";
import { CaptureRecovery, useSourceCapture } from "./PurchaseSourceCapture";

// Invoices (Jeff 2026-12-23, step 5 of the new screens; layout only): bring a supplier's file in, look at each line, and
// put it on the record. The reading, the checks, the posting and what happens when an answer is lost are the old tab's
// own (PurchaseImportsTab.js, PurchaseSourceCapture.js); this page only shows them differently. A line is never taken as
// right by itself: someone presses it. Fees and tax stay out of food cost, as before.
const h1 = "font-display text-3xl font-bold text-jm-ink-strong", h2 = "font-display text-2xl font-bold text-jm-ink-strong", soft = "text-base text-jm-ink-2", label = "block text-base font-semibold text-jm-ink-strong", field = `${box} block w-full min-h-[52px] mt-1 font-normal`;
const bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", good = "rounded-xl bg-jm-ok-soft text-jm-ok font-semibold p-3 text-base";
const STATE = { awaiting_review: "Needs a look", held: "On hold", posted: "On the record" }, KINDS = [["food", "Food"], ["nonfood", "Not food"], ["fee", "A fee"], ["tax", "Tax"]];
const MOVES = [["receipt", "It came in"], ["physical_return", "It went back"], ["price_credit", "Money back only"], ["no_inventory", "Nothing came in"]], CHECKED = "Checked against the invoice";
const day = v => /^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? dayText(String(v).slice(0, 10)) : "", money = v => v == null || v === "" || Number.isNaN(Number(v)) ? null : dollars(v);
const Fold = ({ title, children, ...more }) => <details className={`${card} p-5`} {...more}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">{title}</summary>{children}</details>;

// The server wants what went back as less than zero (purchase_api.py); a person types how many.
const bare = v => String(v ?? "").trim().replace(/^[+-]\s*/, ""), signed = (v, move) => move === "physical_return" && bare(v) ? `-${bare(v)}` : bare(v), none = v => v == null || v === "" || Number(v) === 0;
// What still has to be filled in before a line says something, in the order it is asked; "" when it says it all.
export function lineGap(r, amount) {
  if (r.classification !== "food") return "";
  if (r.movement_kind === "no_inventory") return none(amount) ? "" : "This line has an amount, so say what came in, what went back or what the money is for.";
  if (r.movement_kind === "receipt" && Number(amount) < 0) return "The amount is less than zero, so it didn't come in. Say it went back, or that it's money back only.";
  if (r.movement_kind !== "receipt" && Number(amount) > 0) return "The amount is more than zero, so it isn't money back. Say it came in.";
  if (!r.item_code) return "Pick which item this is.";
  if (!r.base_unit) return "Pick what this item is measured in.";
  if (r.movement_kind === "price_credit") return !r.original_line_id ? "Pick the purchase this money is for." : !r.movement_date ? "Pick the day of the credit." : "";
  const back = r.movement_kind === "physical_return";
  if (!(back ? isMoreThanZero : isZeroOrMore)(back ? bare(r.received_quantity) : r.received_quantity)) return back ? "Type how many went back." : "Type how many came in.";
  if (!String(r.received_unit || "").trim()) return "Type what they were counted in, like case.";
  if (!isMoreThanZero(r.base_units_per_received_unit)) return `Type how much is in one ${r.received_unit}.`;
  return back && !r.movement_date ? "Pick the day it went back." : "";
}
export function lineSays(r, items) {
  if (r.classification !== "food") return `${KINDS.find(([k]) => k === r.classification)?.[1] || r.classification}, so it stays out of food cost.`;
  if (r.movement_kind === "no_inventory") return "Food, but nothing came in.";
  const name = items.find(i => i.code === r.item_code)?.name || r.item_code;
  if (r.movement_kind === "price_credit") return `Money back on ${name}. No stock changes.`;
  const n = bare(r.received_quantity), each = `${Number(n)} ${many(n, r.received_unit)} of ${Number(r.base_units_per_received_unit)} ${unitName(r.base_unit)}`, all = amountText(times(n, String(r.base_units_per_received_unit).trim()), r.base_unit);
  return r.movement_kind === "physical_return" ? `${name}: ${each} went back, ${all} in all.` : `${name}: ${each}, ${all} in all.`;
}

export function InvoicesPage({ rid, actorId, drafts, focus, onUnitsSaved, onOpen }) {
  const work = usePurchaseInvoices({ restaurantId: rid, actorId }), { ready, asked, reportingReady, error, message, busy, setBusy, files, more, selected, openFile, closeFile, olderFiles, manualReady, unitsReady, vendors, items, history, previewEpoch, recoveryUnavailable, discardReview, pendingCorrections, pendingPurchases, correctionRecoveryUnavailable, correctionDiscard } = work;
  const capture = useSourceCapture({ restaurantId: rid, actorId, onBusy: setBusy, onCaptured: work.sourceCaptured }), top = useRef(null), units = useRef(null);
  useEffect(() => { top.current?.scrollIntoView?.({ block: "start" }); }, [selected?.id, !!discardReview]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (focus && unitsReady && units.current) units.current.open = true; }, [focus, unitsReady]);
  const said = <>{error && <p role="alert" className={bad}>{error}</p>}{message && <p role="status" className={good}>{message}</p>}</>;
  // What is on its way right now isn't lost; it shows here only once an answer failed to come or said no.
  const recovery = !!(correctionDiscard || discardReview || (!busy && (pendingCorrections.length || pendingPurchases.length))) && <div className="jm-big space-y-4"><p className={warn}>Something sent from here isn't settled yet. Look at it before anything else.</p><InvoiceRecovery work={work} /></div>;
  if (!ready) return <div className="space-y-4" data-testid="invoices-page"><h1 className={h1}>Invoices</h1>{said}{!error && <p role="status" className="text-base">{asked ? "Invoices aren't set up for this store yet." : "Loading…"}</p>}</div>;
  const pack = unitsReady && <details ref={units} className={`${card} p-5`}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Set how much is in a case</summary><p className={soft}>Set it once for a supplier's item and each new invoice starts with it filled in.</p><div className="jm-big mt-3"><InventoryUnitSetup restaurantId={rid} focus={focus} onSaved={onUnitsSaved} /></div></details>;
  const file = selected && <div className="space-y-4 scroll-mt-32" data-testid="invoice-file">
    <button type="button" className={alt} disabled={busy} onClick={closeFile}>Back to all invoices</button>
    <div><h1 className={h1}>{selected.original_filename}</h1><p className={soft}>{selected.documents.length === 1 ? "1 invoice" : `${selected.documents.length} invoices`} in this file.</p></div>
    {said}{recovery}{!!selected.parse_errors?.length && <p role="alert" className={bad}>Parts of this file couldn't be read: {selected.parse_errors.join("; ")}</p>}
    {!selected.documents.length && <p className={warn}>No invoice was read from this file. It is kept as proof. Type the invoice in under "Type an invoice in" on the list.</p>}
    {selected.documents.map(d => <Invoice key={`${previewEpoch}:${selected.id}:${d.id}:${d.status}`} document={d} items={items} history={history} busy={busy || recoveryUnavailable || !!discardReview} work={work} drafts={drafts} keptAs={`invoice-review:${rid}:${d.id}`} counts={reportingReady} />)}
    {selected.documents.filter(d => d.correctionAvailable && !pendingCorrections.some(r => r.documentId === d.header.document_id)).map(d => <Fold key={`fix:${previewEpoch}:${d.id}`} title={`Fix ${d.header.document_number}, which is already on the record`}><p className={soft}>The first version is kept. Its amounts are taken back and the right ones go on together.</p><div className="jm-big mt-3"><PurchaseCorrectionReview document={d} items={items} history={history} onPreview={work.previewCorrection} onCorrect={work.correct} onHistory={work.corrections} busy={busy || correctionRecoveryUnavailable || !!correctionDiscard} /></div></Fold>)}
    <Fold title="The file as it arrived"><div className="jm-big mt-3"><InvoiceSource work={work} /></div></Fold>
  </div>;
  const off = busy || capture.unavailable || capture.fileHeld;
  // The list stays in place behind an open file, so an invoice half typed in is still there after looking at its photo.
  return <div ref={top} className="space-y-4 scroll-mt-32" data-testid="invoices-page">{file}<div hidden={!!selected}><div className="space-y-4">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className={h1}>Invoices</h1><p className={soft}>Bring in what a supplier billed, check each line, and put it on the record.</p></div><button type="button" className={alt} onClick={() => onOpen("history")}>Purchase history</button></div>
    {!selected && said}{capture.error && <p role="alert" className={bad}>{capture.error}</p>}{!selected && recovery}{!!capture.records.length && <div className="jm-big"><CaptureRecovery capture={capture} busy={busy} /></div>}
    <section className={`${card} p-5`} aria-label="Bring an invoice in"><h2 className={h2}>Bring an invoice in</h2>
      {manualReady && <div className="flex flex-wrap gap-2 mt-3" role="group" aria-label="What kind of file">{[["csv", "US Foods or PFG file"], ["source", "A photo, PDF or receipt"]].map(([k, t]) => <button type="button" key={k} aria-pressed={capture.kind === k} className={capture.kind === k ? go : `${alt} min-h-[60px]`} disabled={off} onClick={() => capture.chooseKind(k)}>{t}</button>)}</div>}
      <p className={`${soft} mt-2`}>{capture.kind === "csv" ? "The CSV file you download from their ordering site. Its lines are read for you." : "It is kept as proof. Its lines aren't read; type them in below."}</p>
      <div className="flex flex-wrap items-end gap-3 mt-3"><label className={label}>File<input key={`${capture.kind}:${capture.fileHeld}`} type="file" aria-label="Invoice file" className={field} accept={capture.kind === "csv" ? ".csv,text/csv" : undefined} disabled={off} onChange={e => capture.setFile(e.target.files?.[0] || null)} /></label>
        <button type="button" className={go} disabled={off || !capture.file} onClick={capture.sendFile}>{busy ? "Working…" : "Bring it in"}</button></div></section>
    <section className={`${card} p-5`} aria-label="Invoice files"><h2 className={h2}>Files</h2>
      {!files.length && <p className="text-base mt-2">No invoices are in yet.</p>}
      {files.map(f => <div key={f.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3"><span className="min-w-0"><b className="block text-lg text-jm-ink-strong break-words">{f.original_filename}</b><span className={soft}>Brought in {dayOf(f.captured_at)}</span></span><button type="button" className={alt} disabled={busy} aria-label={`Open ${f.original_filename} from ${dayOf(f.captured_at)}`} onClick={() => openFile(f.id)}>Open</button></div>)}
      {more && <button type="button" className={`${alt} mt-3`} disabled={busy} onClick={olderFiles}>Older files</button>}</section>
    {manualReady && <Fold title="Type an invoice in"><div className="jm-big mt-3"><ManualPurchaseEntry key={capture.epoch} vendors={vendors} files={files} onCapture={capture.submitManual} busy={busy || capture.unavailable || capture.manualHeld} /></div></Fold>}
  </div></div>{pack}</div>;
}

function Invoice({ document: d, items, history, busy, work, drafts, keptAs, counts }) {
  const v = usePurchaseReview({ document: d, onPost: work.post, onCheckSaved: work.checkSaved, onInspectSaved: work.inspectSaved, busy, kept: drafts, keptAs }), h = d.header, vendor = work.vendors.find(x => x.id === h.vendor_id)?.name || h.vendor_id;
  const { reviews, posted, corrected, recovery, retained, submitted, frozen } = v, held = d.status === "held" && !corrected, off = busy || v.checkingSaved, left = d.lines.filter(l => !reviews[l.id].verified || !reviews[l.id].note.trim()).length, receipt = d.lines.some(l => reviews[l.id].classification === "food" && reviews[l.id].movement_kind === "receipt");
  const sent = work.pendingPurchases.find(r => r.versionId === d.id), undated = receipt && !v.receivedDate && !submitted;
  const facts = [["Lines", money(d.totals.lineTotal)], ["Fees", money(h.fees_source)], ["Tax", money(h.tax_source)], ["Store cost not on lines", money(d.totals.storeCost)], ["Invoice total", money(d.totals.statedTotal)]].filter(([, x]) => x), gap = d.totals.difference != null && Number(d.totals.difference) !== 0 ? money(String(d.totals.difference).replace(/^[+-]/, "")) : null;
  return <section className={`${card} p-5 space-y-4`} aria-label={`Invoice ${h.document_number}`}>
    <div className="flex flex-wrap justify-between items-start gap-3"><div><h2 className={h2}>{vendor} {h.document_type === "credit" ? "credit" : "invoice"} {h.document_number}</h2><p className={soft}>{h.invoice_date ? `Dated ${day(h.invoice_date)}` : "No date on it"}</p></div><b className={`text-lg ${posted ? "text-jm-ok" : "text-jm-warn"}`}>{corrected ? "On the record, then corrected" : STATE[d.status] || d.status}</b></div>
    <p className="text-lg text-jm-ink">{facts.map(([t, x]) => `${t} ${x}`).join(" + ").replace(/ \+ Invoice total/, " = Invoice total") || "No totals on it."}</p>
    {gap && <p className={warn}>{gap} of the total isn't explained by its lines, fees and tax.</p>}
    {!posted && <p className={soft}>Fees and tax are kept apart and don't go into food cost.{d.totals.storeCost != null ? " So are charges on no line, kept as a separate store cost." : ""}</p>}
    {!!d.errors.length && <p role="alert" className={bad}>{held ? "On hold: " : ""}{d.errors.join("; ")}</p>}
    {recovery?.kind === "other_request" && <p role="alert" className={bad}>Someone else already put this invoice on the record. What you typed is kept here. Look at what was saved before changing anything.</p>}
    {recovery?.kind === "held" && <p role="alert" className={bad}>On hold: {recovery.document.errors.join("; ") || "a manager has to look at it"}. What you sent is kept here.</p>}
    {!posted && receipt && <label className={label}>What day did it arrive?<input type="date" aria-label={`Day ${h.document_number} arrived`} className={`${field} max-w-[260px]`} value={v.receivedDate} disabled={frozen} onChange={e => v.setReceivedDate(e.target.value)} /><span className={`${soft} font-normal block mt-1`}>{counts ? "This is the day it counts for in food cost from counts. Weekly food cost goes by the invoice's own date." : "Food cost doesn't use these purchases yet."}</span></label>}
    {!posted && d.lines.map((l, i) => <Line key={l.id} line={l} n={i + 1} r={reviews[l.id]} change={p => v.change(l.id, p)} items={items} history={history} vendorId={h.vendor_id} frozen={frozen} />)}
    {v.error && <p role="alert" className={bad}>{v.error}</p>}{v.savedStatus && <p role="status" className={warn}>{v.savedStatus.startsWith("No posted outcome") ? "It isn't on the record yet. Send the same thing again, or check again in a minute." : v.savedStatus}</p>}{v.detailsError && <p role="alert" className={bad}>{v.detailsError}</p>}
    {retained?.needsCheck && <p role="status" className={warn}>You sent this before and no answer came back. Check whether it was saved first.</p>}
    {(recovery?.document?.header?.posted_batch_id || h.posted_batch_id) && <button type="button" className={alt} disabled={off} onClick={v.inspect}>Show what was saved</button>}
    {v.savedDetails && <div className="jm-big"><SavedPurchase details={v.savedDetails} /></div>}
    {!posted && !held && <div className="border-t border-jm-line pt-4 space-y-3">
      <label className="flex items-center gap-3 text-lg text-jm-ink-strong min-h-[52px]"><input type="checkbox" aria-label={`${h.document_number} is in US dollars`} className="w-6 h-6" checked={v.currencyConfirmed} disabled={frozen} onChange={e => v.setCurrencyConfirmed(e.target.checked)} />The amounts are in US dollars</label>
      <div className="flex flex-wrap items-center gap-3"><button type="button" className={go} disabled={!v.canPost || undated} onClick={v.submit}>{busy ? "Working…" : submitted ? "Send the same thing again" : "Put it on the record"}</button>
        {submitted && <button type="button" className={alt} disabled={off} onClick={v.checkSaved}>{v.checkingSaved ? "Checking…" : "Check if it was saved"}</button>}
        {!submitted && (!v.canPost || undated) && !busy && <span className={soft}>{left ? `${left === 1 ? "1 line" : `${left} lines`} still to look at.` : undated ? "Pick the day it arrived first." : !v.currencyConfirmed ? "Tick the box about dollars first." : ""}</span>}</div>
      {submitted && !busy && (v.refused ? <><p className={soft}>The answer was no, so nothing was saved. What you checked stays.</p>{sent && !work.discardReview && <button type="button" className={alt} onClick={() => work.prepareDiscard(sent)}>Let go of it and change a line</button>}</> : <p className={soft}>What you sent is locked until the answer is known. Sending it again can't save it twice.</p>)}</div>}
  </section>;
}

function Line({ line: l, n, r, change, items, history, vendorId, frozen }) {
  const gap = lineGap(r, l.extended_amount_source), [fix, setFix] = useState(!!gap), food = r.classification === "food", stock = food && ["receipt", "physical_return"].includes(r.movement_kind), back = food && ["physical_return", "price_credit"].includes(r.movement_kind), done = r.verified && !!r.note.trim(), name = l.description_snapshot || `Line ${n}`;
  const billed = [l.shipped_quantity_source ? `${l.shipped_quantity_source} shipped` : "", l.ordered_quantity_source && l.ordered_quantity_source !== l.shipped_quantity_source ? `${l.ordered_quantity_source} ordered` : "", l.weight_source ? `weight ${l.weight_source}` : "", l.pack_description_raw ? `pack ${l.pack_description_raw}` : "", l.pricing_unit_raw || l.vendor_uom_raw ? `priced by ${l.pricing_unit_raw || l.vendor_uom_raw}` : "", l.vendor_sku_snapshot ? `item ${l.vendor_sku_snapshot}` : ""].filter(Boolean).join(", ");
  // An item keeps one measure for good, so one bought before starts with it.
  const pick = code => change({ item_code: code, base_unit: history.find(h => h.item_code === code && h.base_unit)?.base_unit || l.suggestions?.find(s => s.item_code === code)?.base_unit || "" });
  const from = history.filter(h => h.current_receipt !== false && h.vendor_id === vendorId && h.item_code === r.item_code && Number(h.base_quantity) > 0), select = (text, key, value, onChange, options) => <label className={label}>{text}<select aria-label={`${key}, line ${n}`} className={field} value={value} onChange={e => onChange(e.target.value)}>{options}</select></label>, typed = (text, key, k, more) => <label className={label}>{text}<input aria-label={`${key}, line ${n}`} className={field} value={r[k]} onChange={e => change({ [k]: e.target.value })} {...more} /></label>;
  return <fieldset disabled={frozen} data-testid={`invoice-line-${n}`} className={`rounded-2xl border-2 p-4 min-w-0 ${done ? "border-jm-ok" : gap ? "border-jm-warn" : "border-jm-line-strong"}`}>
    <div className="flex flex-wrap justify-between gap-3"><span className="min-w-0"><b className="block text-lg text-jm-ink-strong">{name}</b><span className={soft}>{billed}</span></span><b className="text-lg text-jm-ink-strong">{money(l.extended_amount_source) || "No amount"}</b></div>
    <p className={`text-lg mt-2 ${gap ? "text-jm-warn font-semibold" : "text-jm-ink"}`}>{gap || lineSays(r, items)}</p>
    {!food || !l.suggestions?.length || r.item_code ? null : <div className="flex flex-wrap gap-2 mt-2">{l.suggestions.map(s => <button type="button" key={s.item_code} className={alt} onClick={() => pick(s.item_code)}>It's {s.name}</button>)}</div>}
    <div className="flex flex-wrap items-center gap-3 mt-3">{done ? <b className="text-lg text-jm-ok">Looked at</b> : <button type="button" className={go} disabled={!!gap} aria-label={`${name} is right`} onClick={() => { change({ verified: true, note: r.note.trim() || CHECKED }); setFix(false); }}>This line is right</button>}
      <button type="button" className={alt} aria-expanded={fix} aria-label={fix ? `Close ${name}` : `Change ${name}`} onClick={() => setFix(!fix)}>{fix ? "Close" : "Change it"}</button></div>
    {fix && <div className="grid gap-3 sm:grid-cols-2 border-t border-jm-line mt-4 pt-4">
      {select("What is it?", "What it is", r.classification, k => change({ classification: k, movement_kind: k !== "food" ? "no_inventory" : Number(l.extended_amount_source) < 0 ? "price_credit" : "receipt", received_quantity: bare(r.received_quantity), item_code: "", base_unit: "" }), KINDS.map(([k, t]) => <option key={k} value={k}>{t}</option>))}
      {food && <>{select("What happened?", "What happened", r.movement_kind, k => change({ movement_kind: k, received_quantity: signed(r.received_quantity, k), ...(k === "no_inventory" ? { item_code: "", base_unit: "" } : {}) }), MOVES.map(([k, t]) => <option key={k} value={k}>{t}</option>))}
        {select("Which item?", "Item", r.item_code, pick, <><option value="">Pick one</option>{items.map(i => <option key={i.code} value={i.code}>{i.name}</option>)}</>)}
        {select("Measured in", "Measured in", r.base_unit, k => change({ base_unit: k }), <><option value="">Pick one</option>{PURCHASE_BASE_UNITS.map(u => <option key={u} value={u}>{unitName(u)}</option>)}</>)}
        {stock && <>{typed(r.movement_kind === "receipt" ? "How many came in?" : "How many went back?", "How many", "received_quantity", { inputMode: "decimal", value: r.movement_kind === "receipt" ? r.received_quantity : bare(r.received_quantity), onChange: e => change({ received_quantity: r.movement_kind === "receipt" ? e.target.value : signed(e.target.value, r.movement_kind) }) })}{typed("Counted in (case, bag, lb)", "Counted in", "received_unit")}{typed(`How many ${r.base_unit ? unitName(r.base_unit) : "of those"} in one ${r.received_unit || "of them"}?`, "In each", "base_units_per_received_unit", { inputMode: "decimal" })}</>}
        {back && <>{typed("What day?", "Day", "movement_date", { type: "date" })}{select("Which purchase was it?", "Purchase", r.original_line_id, k => change({ original_line_id: k }), <><option value="">{r.movement_kind === "price_credit" ? "Pick one" : "It isn't listed"}</option>{from.map(h => <option key={h.fact_id || h.line_id} value={h.line_id}>{h.document_number}, {h.description_snapshot}, {day(h.inventory_record_date)}</option>)}</>)}</>}</>}
      {typed("A note, if something was off", "Note", "note", { maxLength: 2000 })}
    </div>}
  </fieldset>;
}
