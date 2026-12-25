import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { fmtMoney, todayISO } from "../lib/calc";
import { canonicalStoreId } from "../lib/purchaseContract";
import { BULK_MADE_AT, bulkDayGroup } from "../lib/prepTracks";
import { partName } from "../lib/needsAction";
import { SEND_BACK_REASONS, clock, short, waitingReport } from "../lib/prepList";
import { UNCONFIRMED, errorText, useSave } from "../lib/useSave";
import { alt, box, card, entryOf, go, recordedMade } from "./BulkPrepSheetNew";
import { storeName } from "./BulkSupply";
import { Receive } from "./ManagerToday";
import { SHORTAGE_REASONS } from "./ShortageReport";
import { StaffPrepCountReview } from "./StaffPrepCounts";
import { validProductionAck, validProductionReview, validProductionState } from "./StaffPrepProduction";

// Approvals (Jeff 2026-12-22): one list of everything at this store that waits for a yes: what cooks report they
// made, Bulk that arrived or was entered on the prep tablet, count sheets, and orders for an owner. Each is decided
// with the save its own page already uses, and the server still decides who may.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong";
const note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const DAYS = 7;   // reports from the last week; count sheets and deliveries wait however old they are
const daysBack = n => { const d = new Date(`${todayISO()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const dayName = iso => iso === todayISO() ? "today" : iso === daysBack(1) ? "yesterday" : new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
const pick = on => `${alt} ${on ? "!bg-jm-accent !text-jm-on-accent" : ""}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function ApprovalsPage({ rid, user, initialDay, drafts, onOpen, onOpenOrder }) {
  const store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid], owner = user?.role === "owner";
  const [view, setView] = useState(null), [epoch, setEpoch] = useState(0), [said, setSaid] = useState(""), refresh = () => setEpoch(n => n + 1);
  const other = initialDay && (initialDay < daysBack(DAYS - 1) || initialDay > todayISO()) ? initialDay : null;   // opened from another day's list
  useEffect(() => {
    let live = true;
    const days = Array.from({ length: DAYS }, (_, n) => daysBack(n)), failed = []; if (other) days.push(other);
    const part = (name, go) => Promise.resolve().then(go).catch(e => { failed.push([name, errorText(e)]); return null; });
    (async () => {
      const [queues, supply, sheet, orders] = await Promise.all([
        Promise.all(days.map(day => part("what cooks reported", async () => { const q = await api.acceptanceQueue(rid, day); if (q?.day !== day || !q.waiting || !Array.isArray(q.output)) throw new Error("That answer was for another day."); return q; }))),
        maker ? part("the Bulk deliveries", async () => { const d = await api.bulkSupply(rid, daysBack(28)); if (d?.store_id !== store) throw new Error("That answer was for another store."); return d; }) : null,
        !maker && bulkDayGroup(todayISO()) ? part("the Bulk prep sheet", async () => { const [s, p] = await Promise.all([api.bulkPrepSheet(rid, todayISO()), api.prepProgress(rid, todayISO(), "bulk")]); return { s, p }; }) : null,
        owner ? part("the orders", async () => { const all = await api.ownerOrders(); if (!Array.isArray(all)) throw new Error("The answer wasn't complete."); return all.filter(o => o.restaurantId === rid); }) : null]);
      // The amounts behind each waiting report, one read for each day and list that has one.
      const wanted = [...new Set(queues.filter(Boolean).flatMap(q => q.output.map(o => `${q.day}|${o.track}`)))];
      const reports = (await Promise.all(wanted.map(async k => { const [day, track] = k.split("|"); const s = await part("what cooks reported", async () => { const r = await api.staffProductionReviewSetup(rid, day, track); if (!validProductionState(r, rid, day, track)) throw new Error("The reports weren't confirmed for this store and day."); return r; });
        return (s?.submissions || []).map(waitingReport).filter(Boolean).map(event => ({ day, track, event })); }))).flat();
      if (live) setView({ queues, reports, supply, sheet, orders: orders || [], failed });
    })();
    return () => { live = false; };
  }, [rid, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!view) return <div data-testid="approvals-page"><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Approvals</h1><p role="status" className="mt-2">Checking what's waiting…</p></div>;

  const now = view.queues[0] || view.queues.find(Boolean), who = Object.fromEntries(view.queues.filter(Boolean).flatMap(q => q.output.map(o => [o.id, o])));
  const arrived = (view.supply?.requests || []).filter(r => r.store_id === store && r.status === "sent"), sheets = now?.waiting.prep_counts || 0, counts = now?.waiting.nightly_counts || 0, shortages = view.queues[0]?.shortages || [];
  const entered = view.sheet ? bulkEntries(view.sheet) : null, total = view.reports.length + arrived.length + sheets + counts + view.orders.length + (entered?.n ? 1 : 0);
  const failed = [...new Map(view.failed).entries()], done = text => { setSaid(text); refresh(); };
  return <div className="space-y-4" data-testid="approvals-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Approvals</h1>
      <p role="status" className={`text-lg font-semibold ${total || failed.length ? "text-jm-warn" : "text-jm-ok"}`} data-testid="approvals-summary">{total ? `${plural(total, "thing")} waiting` : failed.length ? "Not everything could be checked" : "Nothing is waiting"}</p><p className="text-base text-jm-ink-2">Cook reports are checked for the last {DAYS} days{other ? ` and ${dayName(other)}` : ""}.</p></div>
      <button type="button" className={alt} onClick={refresh}>Refresh</button></div>
    {failed.map(([name, text]) => <p key={name} role="alert" className={note}>Couldn't read {name}: {text}</p>)}
    {said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}
    {view.orders.map(o => <section key={o.id} className={`${card} p-5 flex flex-wrap justify-between items-center gap-3`} aria-label={`Order from ${o.vendor}`}><span className="text-base"><b className="block text-lg text-jm-ink-strong">{o.vendor} order</b>{plural(o.lines?.length || 0, "line")}, {o.total == null ? "a price is missing, so no total" : fmtMoney(o.total)}</span>
      <button type="button" className={go} onClick={() => onOpenOrder(rid, o.id)}>Review order</button></section>)}
    {entered?.n > 0 && <section className={`${card} p-5 flex flex-wrap justify-between items-center gap-3`} aria-label="Bulk entered on the prep tablet"><span className="text-base"><b className="block text-lg text-jm-ink-strong">Bulk entered on the prep tablet</b>{entered.who} entered {plural(entered.n, "item")}. Check the amounts, then save them.</span>
      <button type="button" className={go} onClick={() => onOpen({ track: "bulk", day: todayISO(), sub: "sheet" })}>Open the Bulk sheet</button></section>}
    {arrived.map(r => <section key={r.id} className={card + " p-5"} aria-label="Bulk to check in"><h2 className={h2}>Bulk from {storeName(maker)}, sent for {dayName(r.run_date)}</h2><Receive rid={rid} request={r} by={user?.name || "the signed-in manager"} held={view.supply?.made_not_received} onDone={() => done("The Bulk delivery is checked in.")} /></section>)}
    {view.reports.map(r => <Report key={r.event.id} rid={rid} {...r} from={who[r.event.id]} canAccept={now?.can_accept !== false} canReturn={!!now?.can_send_back} drafts={drafts} onDone={done} />)}
    {sheets > 0 && <section className={card + " p-5 space-y-3 jm-big"} aria-label="Prep count sheets"><StaffPrepCountReview key={`sheets:${epoch}`} rid={rid} drafts={drafts} /></section>}
    {counts > 0 && <section className={`${card} p-5 flex flex-wrap justify-between items-center gap-3`} aria-label="Item count sheets"><span className="text-base"><b className="block text-lg text-jm-ink-strong">{plural(counts, "item count sheet")}</b>Staff sent {counts === 1 ? "it" : "them"} in for the item count.</span><button type="button" className={go} onClick={() => onOpen({ page: "counts" })}>Open counts</button></section>}
    {!!shortages.length && <section className={card + " p-5"} aria-label="Reported short today"><h2 className={h2}>Reported short today</h2><p className="text-base text-jm-ink-2">Notes from cooks. There's nothing to approve, and they don't change any amount.</p>
      {shortages.map(s => <p key={s.id} className="border-t border-jm-line py-2 text-base"><b className="text-jm-ink-strong">{s.task_snapshot?.name || "An item"}</b>{s.short_quantity ? `: ${short(s.short_quantity)} ${s.task_snapshot?.source_unit || ""} short` : ""}. {SHORTAGE_REASONS.find(x => x.id === s.reason)?.label || s.reason}. {s.staff_name}{clock(s.reported_at) ? `, ${clock(s.reported_at)}` : ""}. {s.note}</p>)}</section>}
  </div>;
}

// Items the prep tablet entered that no manager has saved yet.
export function bulkEntries({ s, p }) {
  const own = s.sections?.find(x => x.kind === "own")?.lines || [], share = s.sections?.find(x => x.kind === "made_for"), saved = recordedMade(p, own);
  const lines = [...own.filter(l => entryOf(l) && !(saved[l.product_id] > 0)), ...(share?.request?.status === "requested" ? share.lines.filter(entryOf) : [])];
  return { n: lines.length, who: [...new Set(lines.map(l => entryOf(l).entered_by))].join(" and ") };
}

function Report({ rid, day, track, event, from, canAccept, canReturn, drafts, onDone }) {
  const save = useSave(`report:${event.id}`, drafts), [back, setBack] = useState(false), [why, setWhy] = useState("");
  const snap = event.review_snapshot, batch = snap.submission.batch, unit = snap.batch?.review?.outputUnit || "", task = snap.sources?.task, planned = task?.planned_quantity, planUnit = task?.task_snapshot?.source_unit, factor = Number(task?.factor);
  const made = snap.batch?.review?.usableBaseOutput != null && factor > 0 ? `${short(Number(snap.batch.review.usableBaseOutput) / factor)} ${planUnit}` : `${short(batch.output_quantity)} ${unit}`, before = factor > 0 ? Number(snap.sources?.progress?.reviewed_base_quantity || 0) / factor : 0;
  const typed = batch.inputs.filter(i => i.measurement_basis === "measured"), name = task?.task_snapshot?.name || from?.task_name || "Prep item", person = from?.staff_name || snap.sources?.member?.name || "A cook";
  async function decide(decision, finish, reason) {
    const sent = save.waiting("decide")?.body || { decision, task_complete: finish };   // an unanswered decision is the one sent again
    const r = await save.run("decide", async () => {
      const body = { submission_id: event.id, decision, task_complete: finish, note: reason }, review = await api.previewStaffProductionDecision(rid, day, track, body);
      if (!validProductionReview(review, body, rid, day, track, true, event)) throw new Error("This report changed. Refresh and look again.");
      return { review, body: { ...body, expected_review_hash: review.reviewHash, reviewed: true } };
    }, a => api.decideStaffProduction(rid, day, track, a.body, a.key), (x, a) => validProductionAck(x, a, rid, day, track, true));
    if (r && save.isLive()) onDone(sent.decision === "accepted" ? `${name}: ${made} accepted${sent.task_complete ? ", finished" : ""}.` : `${name} went back to ${person}.`);
  }
  // An answer that never came repeats exactly what was pressed, whichever button is pressed now.
  const waiting = save.waiting("decide"), who = api.currentSession?.()?.user?.name || "the signed-in manager", locked = !!save.busy;
  return <section className={card + " p-5 space-y-3"} aria-label={`${name} from ${person}`} data-testid="report">
    <div className="flex flex-wrap justify-between items-start gap-3"><span className="text-base"><b className="block text-lg text-jm-ink-strong">{name}</b>{person} made it {dayName(day)}{clock(event.recorded_at) ? `, sent ${clock(event.recorded_at)}` : ""}. {partName(track)} list.{from && !from.identity_verified ? " Sent with a shared PIN, so the name isn't checked." : ""}</span>
      <span className="text-right"><b className="block text-3xl text-jm-ink-strong">{made}</b><span className="text-base text-jm-ink-2">{planned != null ? `of ${short(planned)} ${planUnit} planned` : ""}{before > 0 ? `, ${short(before)} accepted before it was sent` : ""}</span></span></div>
    {event.note && event.note !== "Reported from My shift" && <p className="text-base">“{event.note}”</p>}
    {typed.length ? <div className="text-base"><b className="text-jm-ink-strong">Weighed or measured by the cook:</b> {typed.map(i => `${short(i.quantity)} ${i.source_unit}${snap.batch?.review?.movements?.find(m => m.recipe_line_id === i.recipe_line_id)?.raw_item_code ? ` of ${snap.batch.review.movements.find(m => m.recipe_line_id === i.recipe_line_id).raw_item_code}` : ""}`).join(", ")}</div> : <p className="text-base text-jm-ink-2">Ingredients are counted from the recipe.</p>}
    {save.error && <p role="alert" className={bad}>{save.error.text}</p>}
    {waiting && !locked ? <button type="button" className={go} onClick={() => decide()}>{save.error?.text === UNCONFIRMED ? "Send it again" : `Send again: ${waiting.body.decision === "accepted" ? "accept" : "send back"}`}</button>
      : back ? <div className="rounded-xl bg-jm-surface-2 p-3 space-y-3" aria-label="Why it goes back"><div className="flex flex-wrap gap-2" role="group" aria-label="Reason">{SEND_BACK_REASONS.map(r => <button key={r} type="button" className={pick(why === r)} aria-pressed={why === r} disabled={locked} onClick={() => setWhy(r)}>{r}</button>)}</div>
        <label className="block text-base font-semibold text-jm-ink">Or say why<input aria-label="Reason it goes back" className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={500} value={why} onChange={e => setWhy(e.target.value)} /></label>
        <div className="flex flex-wrap gap-2"><button type="button" className={go} disabled={locked || !why.trim()} onClick={() => decide("rejected", false, why.trim())}>{locked ? "Sending…" : "Send it back"}</button><button type="button" className={alt} disabled={locked} onClick={() => setBack(false)}>Close</button></div></div>
        : canAccept ? <div className="flex flex-wrap gap-2"><button type="button" className={go} disabled={locked} onClick={() => decide("accepted", true, `Accepted by ${who}`)}>{locked ? "Saving…" : "Accept, it's finished"}</button><button type="button" className={alt} disabled={locked} onClick={() => decide("accepted", false, `Accepted by ${who}`)}>Accept, more to come</button>
          {canReturn && <button type="button" className={alt} disabled={locked} onClick={() => setBack(true)}>Send it back</button>}</div>
          : <p className="text-base text-jm-ink-2">Accepting this needs a BOH Shift Leader or above.</p>}
  </section>;
}
