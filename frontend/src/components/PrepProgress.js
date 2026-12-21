import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { canonicalStoreId } from "../lib/purchaseContract";
import { prepTrackLabel } from "../lib/prepTracks";
import { storeName } from "./BulkSupply";
import { cardCls, btnGhost } from "./common";

// Prep progress (Jeff 2026-12-21): for the Prep Manager and the store's managers, per store, day and prep track.
// Each item's plan or need, what was made, where it stands, the exceptions and the comments already saved with
// the work. Read only (backend/prep_progress.py): the buttons open the workflows where the work is done.
// A store whose Bulk is made at another store (Bert's at Rudd's) sees a read-only copy of its own part of
// that run: it never gets a Bulk prep sheet to act on.

const STATES = {
  open: "Open", in_progress: "In progress", finished: "Finished", finished_short: "Finished short",
  review_required: "Review required", unconfirmed: "Progress not confirmed",
  nothing_needed: "Nothing needed", made_short: "Made short", made: "Made",
  not_requested: "Not requested yet", requested: "Requested, not signed off yet", sent: "Signed off and sent, not accepted yet",
  accepted: "Accepted", cancelled: "Cancelled",
  linked: "Recorded, linked to a task", not_planned: "Recorded, on no plan today",
};
const stateLabel = s => STATES[s] || s;
// Decimal strings from the server, shown without trailing zeros and never through floating point.
export const plain = v => {
  const s = String(v ?? "");
  return /^-?\d+\.\d+$/.test(s) ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};
export const shownAmount = a => !a ? "—" : a.quantity != null && a.unit ? `${plain(a.quantity)} ${a.unit}` : `${plain(a.base_quantity)} ${a.base_unit || ""}`.trim();
const when = at => {
  if (!at) return "";
  const d = new Date(String(at).replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(d.getTime()) ? String(at) : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};
const detail = e => typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Prep progress could not be read. Refresh.";
const flagged = row => (row.exceptions || []).length > 0;

function Comments({ items, name }) {
  if (!items?.length) return null;
  return <details className="mt-1"><summary className="text-sm cursor-pointer">Comments ({items.length}){name ? ` on ${name}` : ""}</summary>
    <ul className="text-sm space-y-1 mt-1">{items.map((c, i) => <li key={i}>
      <strong>{c.source}:</strong> <span className="whitespace-pre-line">{c.text}</span>
      {(c.by || c.at) && <span className="text-slate-400"> · {[c.by, when(c.at)].filter(Boolean).join(" · ")}</span>}
    </li>)}</ul>
  </details>;
}

function Exceptions({ items }) {
  if (!items?.length) return null;
  return <ul className="text-sm mt-1" aria-label="Exceptions">{items.map((e, i) => <li key={i}>Exception: {e.text}</li>)}</ul>;
}

function Row({ name, state, facts, exceptions, comments }) {
  return <li className="border-t border-jm-line pt-2 mt-2" aria-label={`Progress ${name}`}>
    <p><strong>{name}</strong> · {stateLabel(state)}</p>
    <p className="text-sm">{facts.filter(([, v]) => v && v !== "—").map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>
    <Exceptions items={exceptions}/>
    <Comments items={comments} name={name}/>
  </li>;
}

function SupplyCopy({ copy, onlyFlagged, title, note }) {
  const lines = copy.lines.filter(l => !onlyFlagged || flagged(l));
  return <section className={`${cardCls} p-4`} aria-label={title}>
    <h4 className="font-semibold">{title}</h4>
    <p className="text-sm text-slate-400">{note}</p>
    {copy.message && <p role="status">{copy.message}</p>}
    {copy.request && <p className="text-sm mt-1">Request status: {stateLabel(copy.request.status)}</p>}
    <Exceptions items={copy.exceptions}/>
    <ul>{lines.map(l => <Row key={l.ordinal ?? l.product_id} name={l.name} state={l.state} exceptions={l.exceptions} comments={l.comments} facts={[
      ["Requested", shownAmount(l.requested)], ["Batches", l.batches != null ? plain(l.batches) : null], ["Made", shownAmount(l.made)],
      ["Sent", shownAmount(l.sent)], ["Kept at the making store", l.held && plain(l.held.base_quantity) !== "0" ? shownAmount(l.held) : null],
      ["Accepted", shownAmount(l.accepted)], ["Short", shownAmount(l.short)], ["Above request", shownAmount(l.above)], ["Packaging", l.packaging]]}/>)}</ul>
    {!copy.lines.length && !copy.message && <p className="text-sm">No items on this request.</p>}
    {onlyFlagged && copy.lines.length > 0 && !lines.length && <p className="text-sm">No exceptions.</p>}
    <Comments items={copy.comments} name="this run"/>
  </section>;
}

export function PrepProgress({ rid, day, track, generation = 0, readApi = api, onOpenPrep }) {
  const enabled = readApi.prepDayTasksEnabled === true && typeof readApi.prepProgress === "function";
  const [view, setView] = useState(null), [onlyFlagged, setOnlyFlagged] = useState(false);
  const key = JSON.stringify([rid, day, track, generation, enabled]);
  useEffect(() => {
    let active = true;
    if (!enabled) { setView(null); return; }
    setView({ key, state: "loading" });
    Promise.resolve().then(() => readApi.prepProgress(rid, day, track)).then(data => {
      if (data?.store_id !== canonicalStoreId(rid) || data.prep_date !== day || data.track !== track) throw new Error("mismatch");
      if (active) setView({ key, state: "ready", data });
    }).catch(e => { if (active) setView({ key, state: "error", message: e?.message === "mismatch" ? "Prep progress was not confirmed for this store and day. Refresh." : detail(e) }); });
    return () => { active = false; };
    // key holds the store, day, track, refresh generation and whether the read is enabled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, readApi]);
  const current = view?.key === key ? view : null;
  const open = sub => onOpenPrep?.({ rid, day, track, sub });
  if (!enabled) return <section className={`${cardCls} p-5 mt-6`} aria-label="Prep progress"><h2 className="font-bold">Prep progress</h2>
    <p role="status">Prep progress needs the dated prep workflow, which is not enabled here.</p></section>;
  const data = current?.state === "ready" ? current.data : null;
  const dated = data?.dated, run = data?.bulk_run;
  const items = (dated?.items || []).filter(i => !onlyFlagged || flagged(i));
  const own = run?.own;
  const ownLines = (own?.lines || []).filter(l => !onlyFlagged || flagged(l));
  const count = data ? [...(dated?.items || []), ...(own?.lines || []), ...(run?.made_for || []).flatMap(c => c.lines), ...(run?.copy?.lines || [])].filter(flagged).length : 0;
  const here = storeName(rid);
  return <section className={`${cardCls} p-5 mt-6 space-y-4`} aria-label="Prep progress" data-testid="prep-progress">
    <div className="flex flex-wrap justify-between gap-3 items-center">
      <h2 className="font-bold">Prep progress · {prepTrackLabel(track)} · {day}</h2>
      <label className="text-sm"><input type="checkbox" aria-label="Only items with exceptions" checked={onlyFlagged} onChange={e => setOnlyFlagged(e.target.checked)}/> Only items with exceptions</label>
    </div>
    <p className="text-sm text-slate-400">Read only. Planned, made, where each item stands, exceptions and comments, as saved in the prep workflows. Use the buttons to act.</p>
    {!current || current.state === "loading" ? <p role="status">Loading prep progress…</p> : current.state === "error" ? <p role="alert">{current.message}</p> : <>
      <p data-testid="prep-progress-summary">{count === 0 ? "No exceptions." : `${count} item${count === 1 ? "" : "s"} with exceptions.`}</p>

      <section aria-label="Dated prep list progress">
        <h3 className="font-semibold">Dated prep list</h3>
        {dated?.available === false ? <p role="status">{dated.message}</p> : <>
          {track === "bulk" && data.bulk_made_at && !dated?.has_plan ? <p role="status" className="text-sm">Bulk for {here} is made at {storeName(data.bulk_made_at)}, so there is no dated Bulk list here. The part of the run made for {here} is below.</p>
            : dated?.message && <p role="status" className="text-sm">{dated.message}</p>}
          {dated?.has_plan && <p className="text-sm">{dated.status === "released" ? "Released plan" : "Draft plan, not released"} · revision {dated.revision}</p>}
          <Exceptions items={dated?.exceptions}/>
          <ul>{items.map(i => <Row key={i.task_id} name={i.name} state={i.state} exceptions={i.exceptions} comments={i.comments} facts={[
            ["Planned", shownAmount(i.planned)], ["Made (reviewed)", i.made ? shownAmount(i.made) : null], ["Remaining", shownAmount(i.remaining)],
            ["Above plan", shownAmount(i.above_plan)], ["Recorded, not linked", shownAmount(i.not_linked)]]}/>)}</ul>
          {onlyFlagged && (dated?.items || []).length > 0 && !items.length && <p className="text-sm">No exceptions.</p>}
          <Comments items={dated?.comments} name="the plan"/>
        </>}
      </section>

      {run && <section aria-label="Bulk run progress" className="space-y-3">
        <h3 className="font-semibold">Bulk run</h3>
        {run.available === false ? <p role="status">{run.message}</p> : !run.run_day ? <p role="status">{run.message}</p> : <>
          {own && <section className={`${cardCls} p-4`} aria-label={`${here} Bulk on the Bulk prep sheet`}>
            <h4 className="font-semibold">{here} Bulk (Bulk prep sheet)</h4>
            <p className="text-sm text-slate-400">Made is the production recorded at {here} today.</p>
            {own.message && <p role="status">{own.message}</p>}
            <ul>{ownLines.map(l => <Row key={l.product_id} name={l.name} state={l.state} exceptions={l.exceptions} comments={l.comments} facts={[
              ["Need", shownAmount(l.need)], ["Batches", l.batches != null ? plain(l.batches) : null], ["Made", shownAmount(l.made)],
              ["Short", shownAmount(l.short)], ["Above the batches planned", shownAmount(l.above)]]}/>)}</ul>
            {onlyFlagged && own.lines.length > 0 && !ownLines.length && <p className="text-sm">No exceptions.</p>}
            {!!own.not_on_sheet?.length && <p className="text-sm text-slate-400">On the dated Bulk list instead: {own.not_on_sheet.join(", ")}.</p>}
          </section>}
          {(run.made_for || []).map(c => <SupplyCopy key={c.store_id} copy={c} onlyFlagged={onlyFlagged} title={`${storeName(c.store_id)} Bulk made at ${here}`}
            note={`Made here for ${storeName(c.store_id)} and still ${storeName(c.store_id)}'s stock until they accept it.`}/>)}
          {run.copy && <SupplyCopy copy={run.copy} onlyFlagged={onlyFlagged} title={`${here} Bulk made at ${storeName(run.copy.maker_store_id)} (read-only copy)`}
            note={`The Bulk work happens at ${storeName(run.copy.maker_store_id)}. This copy shows what ${here} requested, what ${storeName(run.copy.maker_store_id)} signed off as made, sent and kept, and what ${here} accepted.`}/>}
        </>}
      </section>}

      {!!data.other_production?.length && <section aria-label="Other production recorded">
        <h3 className="font-semibold">Other production recorded today</h3>
        <p className="text-sm text-slate-400">Production for {prepTrackLabel(track)} items that are not on today's dated list{track === "bulk" ? " or the Bulk prep sheet" : ""}.</p>
        <ul>{data.other_production.map(o => <Row key={o.product_id} name={o.name} state={o.linked ? "linked" : "not_planned"} exceptions={[]} comments={o.comments}
          facts={[["Made", shownAmount(o.made)]]}/>)}</ul>
      </section>}
    </>}
    <div className="flex flex-wrap gap-2">
      <button className={btnGhost} onClick={() => open("list")}>Open the dated prep list</button>
      <button className={btnGhost} onClick={() => open("accept")}>Open the acceptance queue</button>
      {track === "bulk" && data && !data.bulk_made_at && <button className={btnGhost} onClick={() => open("sheet")}>Open the Bulk prep sheet</button>}
      {track === "bulk" && data?.bulk_made_at && <button className={btnGhost} onClick={() => open("list")}>Open Bulk requests (send and accept)</button>}
    </div>
  </section>;
}
