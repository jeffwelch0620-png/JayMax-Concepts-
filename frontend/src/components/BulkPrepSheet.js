import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { Field, cardCls, inpCls, btnAcc, btnGhost } from "./common";
import { DEFAULT_TIMEZONE, tabletInput } from "../lib/zoneCount";
import { bulkDayGroupLabel } from "../lib/prepTracks";
import { ManifestButton, hasManifest, nextRunDate, storeName } from "./BulkSupply";
import { simpleBatch } from "./StaffPrepProduction";
import { STORE_CODES, isPieceItem } from "../lib/bulkCountSheet";
import { lookFirst } from "../lib/countChecks";
import { checkFirst } from "../lib/notCounted";

// The tablet Bulk Prep Sheet (Jeff 2026-12-21): one page for the Bulk kitchen on a Tuesday or Friday
// run, every Bulk item it makes for itself and for the stores it makes for, each line tagged with its
// store. The server works out par (Tuesday: weekday par, Friday: weekend par), on hand from last
// night's Bulk count, need and whole batches (backend/bulk_prep_sheet.py). What was made is saved
// through the existing flows: the kitchen's own Bulk as production batches (recipe amounts, like a
// cook's report), another store's Bulk as the Bulk supply sign-off, so that stock stays theirs.

export const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
export const decimal = v => /^\d+(?:\.\d+)?$/.test(String(v).trim());
export const plain = v => v == null ? null : String(Number(v)) === "NaN" ? String(v) : String(Number(v));
// An amount in the item's par unit when it is exact there, otherwise in its base unit.
export const shown = (inUnit, base, l) => inUnit != null ? `${plain(inUnit)} ${l.source_unit}` : base != null ? `${plain(base)} ${l.base_unit}` : "—";
// Phase 1 comments (Jeff 2026-12-21): a comment on each item (variance, quality: "made 3, not 4, raw
// peppers ran out") and one note for the whole run, saved as text with what was made: in the production
// batch's note for this kitchen's items, in the sign-off note (labeled by item) for another store's.
export const NOTE_MAX = 2000;
export const clean = v => String(v || "").trim();
export function itemNote(base, comment, runNote) {
  return [base, clean(comment) && `Comment: ${clean(comment)}`, clean(runNote) && `Run note: ${clean(runNote)}`].filter(Boolean).join("\n");
}
export function signOffNote(who, lines, comments, runNote) {
  return [`Bulk prep sheet: made by ${who}`, ...lines.filter(l => clean(comments[l.ordinal])).map(l => `${l.name}: ${clean(comments[l.ordinal])}`),
    clean(runNote) && `Run note: ${clean(runNote)}`].filter(Boolean).join("\n");
}
const tooLong = "These comments are too long to save with one record (2,000 characters). Shorten them.";
// Made is entered in batches (Jeff 2026-12-21: "Bulk Items are made by the batch ... The sheet needs to reflect
// batches made, not volume"): whole or part batches of this kitchen's recipe, never ladles or quarts.
export const batchesText = v => `${v} batch${Number(v) === 1 ? "" : "es"}`;
// Steaks and chops are the exception: counted, cut and entered as pieces.
export const pieces = l => isPieceItem(STORE_CODES[l.store_id], l.name);
// The number to make, in what the line is entered in: whole batches, or for steaks and chops the pieces needed. The
// server's batches for a steak are what it is cut from (a need of 50 chops at 45 a batch is 2), never how many to make.
export const planOf = l => l.batches == null ? null : !pieces(l) ? Number(l.batches)
  : l.need_base_quantity == null || !(Number(l.factor) > 0) ? null : Math.ceil(Number((Number(l.need_base_quantity) / Number(l.factor)).toFixed(6)));
export const madeText = (l, v) => pieces(l) ? `${v} ${l.source_unit}` : batchesText(v);
const STATUS = { requested: "Request received: sign off what you made", sent: "Signed off; waiting for them to accept", accepted: "Accepted" };

// A key and exact body per save, kept until confirmed, so a retry after a lost response replays it.
function useAttempts() {
  const kept = useRef({});
  return {
    get: id => kept.current[id],
    start: (id, body) => (kept.current[id] = kept.current[id] || { key: crypto.randomUUID(), body }),
    drop: id => { delete kept.current[id]; },
  };
}

// A production save has no request status to refuse a second copy, so its key and exact body are kept
// on this device until the server confirms it, across leaving the sheet or reloading, and replayed.
const pendingKey = (rid, day, id) => `jm.bulkSheetPending.${rid}.${day}.${id}`;
export function pendingSave(rid, day, id) { try { return JSON.parse(window.localStorage.getItem(pendingKey(rid, day, id))) || null; } catch { return null; } }
function keepSave(rid, day, id, value) { try { window.localStorage.setItem(pendingKey(rid, day, id), JSON.stringify(value)); } catch { /* private mode: kept in memory only */ } return value; }
export function dropSave(rid, day, id) { try { window.localStorage.removeItem(pendingKey(rid, day, id)); } catch { /* nothing kept */ } }

// One of the kitchen's own lines as a production batch: checked with the server, then its key and exact body
// kept until confirmed (above). setup is api.nativePrepBatchSetup's answer. The new sheet saves the same way.
export async function prepareOwnMade({ rid, day, l, made, who, comment, runNote, setup }) {
  const recipe = (setup.recipes || []).find(r => r.id === l.recipe_version_id);
  if (!recipe || recipe.reviewNeeded) throw new Error("This item's recipe needs review before production can be recorded.");
  if (recipe.lines.some(x => x.source_kind === "prepared")) throw new Error("This recipe uses another prep item. Record it in Production with full details, choosing which batch was used.");
  const tz = setup.policy?.timezone_name || DEFAULT_TIMEZONE;
  const blank = { recipe_version_id: recipe.id, inputs: recipe.lines.map(x => ({ recipe_line_id: x.id, quantity: "", source_unit: x.source_unit, factor: x.factor, source_batch_id: null })) };
  const note = itemNote(`Bulk prep sheet ${day}: ${who.trim()} made ${madeText(l, made)}`, comment, runNote);
  if (note.length > NOTE_MAX) throw new Error(tooLong);
  // Batches made, as a task in "batch" units of the recipe's own yield, so simpleBatch records that many batches.
  const unit = pieces(l) ? { source_unit: l.source_unit, factor: l.factor } : { source_unit: "batch", factor: l.batch_base_yield };
  const batch = simpleBatch(blank, recipe, made, note, day, tz, undefined, unit);
  const p = await api.previewNativePrepBatch(rid, batch);
  return keepSave(rid, day, l.product_id, { key: crypto.randomUUID(), body: { batch, expected_review_hash: p.reviewHash, reviewed: true }, made });
}
// A refusal means nothing was saved, so the kept request is dropped; any other failure keeps it for the retry.
export const refused = e => [400, 403, 404, 409, 422].includes(e?.response?.status);

// The sign-off for another store's Bulk (backend/bulk_prep_sheet.py SignOffIn). made, kept, packaging and comments are by ordinal.
export function signOffBody({ request, lines, handoff, who, made, kept, packaging, comments, runNote }) {
  const note = signOffNote(who.trim(), lines, comments, runNote);
  if (note.length > NOTE_MAX) throw new Error(tooLong);
  return { request_id: request.id, handoff, note,
    lines: lines.map(l => ({ ordinal: l.ordinal, made: made[l.ordinal].trim(), ...(pieces(l) ? { made_in: "par_unit" } : { made_in: "batches", batch_base_yield: String(l.batch_base_yield) }), kept: (kept[l.ordinal] || "0").trim(), ...(packaging(l).trim() ? { packaging: packaging(l).trim() } : {}) })) };
}

// An amount in batches of the recipe (the server's display figure), with the volume underneath for reference.
export const inBatches = v => v == null ? null : batchesText(plain(v));
// On hand is a count, so it reads in the item's backup container when it has one ("1.75 buckets").
const inContainers = l => l.container_unit && l.on_hand_containers != null ? `${plain(l.on_hand_containers)} ${l.container_unit}${Number(l.on_hand_containers) === 1 ? "" : "s"}` : null;
export const onHandText = l => inContainers(l) ?? inBatches(l.on_hand_batches);
const onHandRef = l => [inContainers(l) && inBatches(l.on_hand_batches), shown(l.on_hand_quantity, l.on_hand_base_quantity, l)].filter(x => x && x !== "—").join(" · ");
function Amount({ label, name, text, volume, strong }) {
  return <Field label={label}><p className={`text-lg ${strong ? "font-semibold" : ""}`} aria-label={`${label} ${name}`}>{text ?? "—"}</p>
    {volume && volume !== "—" && <p className="text-xs text-slate-400">{volume}</p>}</Field>;
}

function Line({ l, made, onMade, comment, onComment, extra, disabled, done }) {
  const blocked = !!l.issue;
  return <div className="border border-jm-line rounded-lg p-3 space-y-2" aria-label={`Prep ${l.name} for ${storeName(l.store_id)}`}>
    <div className="flex flex-wrap justify-between gap-2 items-center">
      <p className="font-semibold text-lg">{l.name} <span className="text-xs font-normal rounded px-2 py-1 bg-jm-surface-3 ml-1">{storeName(l.store_id)}</span></p>
      {done && <p role="status" className="text-sm">{done}</p>}
    </div>
    {blocked && <p role="alert" className="text-sm">{l.issue}</p>}
    <div className="grid grid-cols-2 md:grid-cols-6 gap-3 items-end">
      {pieces(l) ? <>
        <Amount label="Par" name={l.name} text={l.par != null ? `${plain(l.par)} ${l.source_unit}` : null} />
        <Amount label="On hand" name={l.name} text={shown(l.on_hand_quantity, l.on_hand_base_quantity, l)} />
        <Amount label="Made, not received" name={l.name} text={shown(null, l.incoming_base_quantity, l)} />
        <Amount label="Need" name={l.name} text={shown(l.need_quantity, l.need_base_quantity, l)} strong />
      </> : <>
        <Amount label="Par" name={l.name} text={inBatches(l.par_batches)} volume={l.par != null ? `${plain(l.par)} ${l.source_unit}` : null} />
        <Amount label="On hand" name={l.name} text={onHandText(l)} volume={onHandRef(l)} />
        <Amount label="Made, not received" name={l.name} text={inBatches(l.incoming_batches)} volume={shown(null, l.incoming_base_quantity, l)} />
        <Amount label="Need" name={l.name} text={inBatches(l.need_batches)} volume={shown(l.need_quantity, l.need_base_quantity, l)} strong />
      </>}
      <Field label={pieces(l) ? `To make (${l.source_unit})` : "Batches to make"}><p className="text-2xl font-bold" aria-label={`Batches ${l.name}`}>{planOf(l) ?? "—"}</p>
        {l.batches != null && <p className="text-xs text-slate-400">1 batch = {shown(l.batch_yield, l.batch_base_yield, l)}</p>}</Field>
      <Field label={pieces(l) ? `Made (${l.source_unit})` : "Batches made"}><input aria-label={`Made ${l.name} for ${storeName(l.store_id)}`} inputMode="decimal" className={`${tabletInput} w-28 text-2xl`}
        value={made} disabled={disabled || (pieces(l) ? !l.source_unit : l.batch_base_yield == null)} onChange={e => /^\d*\.?\d*$/.test(e.target.value) && onMade(e.target.value)} /></Field>
    </div>
    <Field label="Comment (variance, quality)"><input aria-label={`Comment ${l.name} for ${storeName(l.store_id)}`} className={`${tabletInput} w-full`} maxLength={300}
      value={comment} disabled={disabled} placeholder="e.g. made 3, not 4: raw product ran out" onChange={e => onComment(e.target.value)} /></Field>
    {extra}
  </div>;
}

// The kitchen's own Bulk: each line made becomes one production batch at this store, with the recipe
// amounts for what was made marked as a recipe estimate (the cook's report, StaffPrepProduction).
function OwnSection({ rid, day, section, runNote }) {
  const [pending, setPending] = useState(() => Object.fromEntries(section.lines.map(l => [l.product_id, pendingSave(rid, day, l.product_id)]).filter(([, v]) => v)));
  const [made, setMade] = useState(() => Object.fromEntries(Object.entries(pending).map(([id, v]) => [id, v.made])));
  const [comments, setComments] = useState({});
  const [who, setWho] = useState(""), [busy, setBusy] = useState(false), [errors, setErrors] = useState({}), [done, setDone] = useState({}), [error, setError] = useState("");
  const ready = section.lines.filter(l => !done[l.product_id] && (pending[l.product_id] || (decimal(made[l.product_id] || "") && Number(made[l.product_id]) > 0)));
  const forget = id => { dropSave(rid, day, id); setPending(x => { const y = { ...x }; delete y[id]; return y; }); };
  async function save() {
    if (!who.trim() && ready.some(l => !pending[l.product_id])) { setError("Write who made it."); return; }
    setBusy(true); setError(""); setErrors({});
    let setup = null;
    for (const l of ready) {
      try {
        let a = pending[l.product_id];
        if (!a) {
          setup = setup || await api.nativePrepBatchSetup(rid);
          a = await prepareOwnMade({ rid, day, l, made: made[l.product_id], who, comment: comments[l.product_id], runNote, setup });
          setPending(x => ({ ...x, [l.product_id]: a }));
        }
        const r = await api.saveNativePrepBatch(rid, a.body, a.key);
        if (!r?.event?.id) throw new Error("Not confirmed. Save again to retry the same record.");
        forget(l.product_id);
        setDone(x => ({ ...x, [l.product_id]: `Saved: ${madeText(l, a.made)} made` }));
      } catch (e) {
        if (refused(e)) forget(l.product_id);
        setErrors(x => ({ ...x, [l.product_id]: detail(e) }));
      }
    }
    setBusy(false);
  }
  const waiting = Object.keys(pending).length > 0;
  return <section className="space-y-3" aria-label={`${storeName(section.store_id)} Bulk`}>
    <h4 className="font-semibold rounded px-3 py-2 bg-jm-surface-3">{storeName(section.store_id).toUpperCase()} BULK</h4>
    {section.issue && <p role="alert">{section.issue}</p>}
    {(section.checks || []).map((c, i) => <p key={i} role="alert">{lookFirst(c)}</p>)}
    {waiting && <p role="alert">A save was not confirmed. Press the save button to retry the same record; it is not saved twice.</p>}
    {section.lines.map(l => <Line key={l.product_id} l={l} made={made[l.product_id] ?? ""} disabled={busy || !!done[l.product_id] || !!pending[l.product_id]} done={done[l.product_id]}
      onMade={v => setMade(x => ({ ...x, [l.product_id]: v }))} comment={comments[l.product_id] ?? ""} onComment={v => setComments(x => ({ ...x, [l.product_id]: v }))} extra={errors[l.product_id] && <p role="alert" className="text-sm">{errors[l.product_id]}</p>} />)}
    {!!section.not_on_sheet?.length && <p className="text-sm text-slate-400">Made on a set schedule, so on the dated Bulk list instead: {section.not_on_sheet.join(", ")}.</p>}
    {!!section.lines.length && <div className="flex flex-wrap gap-3 items-end">
      <Field label="Made by"><input aria-label={`Made by ${storeName(section.store_id)}`} className={tabletInput} value={who} onChange={e => setWho(e.target.value)} /></Field>
      <button className={`${btnAcc} text-lg px-6 py-3`} disabled={busy || !ready.length} onClick={save}>{busy ? "Saving…" : waiting ? "Retry the same save" : `Save ${storeName(section.store_id)} made`}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

// Another store's Bulk: what was made goes on its Bulk request as the maker's sign-off (sent, and any
// part kept here for them, which is still their stock), so it stays theirs until they accept it.
function MadeForSection({ rid, day, maker, section, onSaved, runNote }) {
  const request = section.request, open = request?.status === "requested", owner = storeName(section.store_id), here = storeName(maker);
  const [made, setMade] = useState({}), [kept, setKept] = useState({}), [pack, setPack] = useState({}), [handoff, setHandoff] = useState("delivery"), [who, setWho] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [comments, setComments] = useState({});
  const attempts = useAttempts();
  const reset = () => attempts.drop("signoff");
  const all = open && section.lines.length && section.lines.every(l => decimal(made[l.ordinal] ?? "") && decimal(kept[l.ordinal] || "0"));
  const packaging = l => pack[l.ordinal] ?? (Number(made[l.ordinal]) > 0 ? madeText(l, made[l.ordinal]) : "");
  async function signOff() {
    if (!who.trim()) { setError("Write who made it."); return; }
    setBusy(true); setError("");
    try {
      let a = attempts.get("signoff");
      if (!a) {
        const body = signOffBody({ request, lines: section.lines, handoff, who, made, kept, packaging, comments, runNote });
        const p = await api.previewBulkSheetSignOff(rid, day, body);
        a = attempts.start("signoff", p.step);
      }
      const r = await api.signBulkStep(rid, request.id, a.body, a.key);
      if (!r?.request?.id) throw new Error("Not confirmed. Sign off again to retry the same sign-off.");
      reset(); onSaved();
    } catch (e) { if (refused(e)) reset(); setError(detail(e)); }
    finally { setBusy(false); }
  }
  const frozen = busy || !!attempts.get("signoff");
  return <section className="space-y-3" aria-label={`${owner} Bulk made at ${here}`}>
    <h4 className="font-semibold rounded px-3 py-2 bg-jm-accent text-jm-on-accent">{owner.toUpperCase()} BULK (made here, stays {owner}'s)</h4>
    {section.issue && <p role="alert">{section.issue}</p>}
    {!request && !section.issue && <p role="alert">{owner} hasn't sent its Bulk request for this run yet. These numbers are from {owner}'s Bulk count last night. {owner} sends it from its Bulk tab (Send Bulk count) before you can sign off what was made.</p>}
    {(section.not_counted || []).map(x => <p key={x.product_id} role="alert">{checkFirst(x, owner)}</p>)}
    {(section.checks || []).map((c, i) => <p key={i} role="alert">{lookFirst(c, owner)}</p>)}
    {request && <div className="flex flex-wrap gap-3 items-center"><p className="text-sm">{STATUS[request.status] || request.status}</p>
      {hasManifest(request) && <ManifestButton rid={rid} request={{ ...request, store_id: section.store_id, run_date: day, kind: "scheduled" }} />}</div>}
    {section.lines.map(l => <Line key={l.ordinal} l={l} made={made[l.ordinal] ?? ""} disabled={!open || frozen} onMade={v => { reset(); setMade(x => ({ ...x, [l.ordinal]: v })); }}
      comment={comments[l.ordinal] ?? ""} onComment={v => { reset(); setComments(x => ({ ...x, [l.ordinal]: v })); }}
      extra={open ? <div className="flex flex-wrap gap-3 items-end">
        <Field label={`Kept at ${here} for ${owner}`}><input aria-label={`Kept ${l.name}`} inputMode="decimal" className={`${tabletInput} w-24`} value={kept[l.ordinal] ?? "0"} disabled={frozen}
          onChange={e => { if (!/^\d*\.?\d*$/.test(e.target.value)) return; reset(); setKept(x => ({ ...x, [l.ordinal]: e.target.value })); }} /></Field>
        <Field label="Packaging"><input aria-label={`Packaging ${l.name}`} className={tabletInput} value={packaging(l)} disabled={frozen} placeholder="e.g. 2 × 20 qt bucket"
          onChange={e => { reset(); setPack(x => ({ ...x, [l.ordinal]: e.target.value })); }} /></Field>
      </div> : l.sent_base_quantity != null ? <p className="text-sm">Signed off: sent {plain(l.sent_base_quantity)} {l.base_unit} · kept here {plain(l.held_base_quantity)} {l.base_unit} · {l.packaging || "no packaging"}</p> : null} />)}
    {open && <div className="flex flex-wrap gap-3 items-end">
      <Field label="Handoff"><select aria-label={`Handoff ${owner}`} className={tabletInput} value={handoff} disabled={frozen} onChange={e => { reset(); setHandoff(e.target.value); }}>
        <option value="delivery">Delivered</option><option value="pickup">Ready for pickup</option></select></Field>
      <Field label="Made by"><input aria-label={`Made by ${owner}`} className={tabletInput} value={who} disabled={frozen} onChange={e => { reset(); setWho(e.target.value); }} /></Field>
      <button className={`${btnAcc} text-lg px-6 py-3`} disabled={busy || !all} onClick={signOff}>{busy ? "Saving…" : attempts.get("signoff") ? "Retry the same sign-off" : `Sign off ${owner} made`}</button>
    </div>}
    {open && !all && <p className="text-sm text-slate-400">Enter what was made for every {owner} item, 0 for any not made.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

// initialDay: the run the manager overview's prep progress was showing, so following an exception opens that run.
export function BulkPrepSheet({ rid, initialDay }) {
  const [day, setDay] = useState(() => initialDay || nextRunDate()), [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0);
  const [notes, setNotes] = useState({}), runNote = notes[day] || "";
  useEffect(() => {
    let active = true; setError("");
    api.bulkPrepSheet(rid, day).then(d => active && setData(d)).catch(e => { if (active) { setData(null); setError(detail(e)); } });
    return () => { active = false; };
  }, [rid, day, epoch]);
  const refresh = () => setEpoch(n => n + 1);
  const store = data?.store_id || rid;
  return <section className={`${cardCls} p-4 space-y-4`} aria-label="Bulk prep sheet">
    <div className="flex flex-wrap gap-3 items-center justify-between bg-jm-surface-3 rounded-lg px-4 py-3">
      <h3 className="font-bold text-lg">{storeName(store).toUpperCase()} | BULK PREP SHEET</h3>
      <div className="flex flex-wrap gap-3 items-center">
        <input aria-label="Bulk run date" type="date" className={inpCls} value={day} onChange={e => setDay(e.target.value)} />
        <span className="text-sm" aria-label="Bulk par group">{bulkDayGroupLabel(day)}</span>
        <button type="button" className={btnGhost} onClick={() => window.print()} disabled={!data}>Print paper backup</button>
      </div>
    </div>
    <p className="text-sm text-slate-400">Amounts are in batches of this kitchen's recipe, on hand in backup containers where the item has one, with the volume underneath; steaks and chops are in pieces. Need = par − on hand (last night's Bulk count) − what is made for that store and not received. Batches to make is need rounded up to whole batches. Enter how many batches were actually made (a half batch is 0.5), or pieces for steaks and chops.</p>
    <Field label="Run note (the whole run: staffing, equipment, deliveries)"><textarea aria-label="Run note" className={`${tabletInput} w-full`} rows={2} maxLength={500}
      value={runNote} onChange={e => setNotes(x => ({ ...x, [day]: e.target.value }))} placeholder="Saved with each item's record when you save" /></Field>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Loading the Bulk prep sheet…</p>}
    {data && data.run_date === day && data.sections.map(s => s.kind === "own"
      ? <OwnSection key={`${day}:${s.store_id}`} rid={rid} day={day} section={s} runNote={runNote} />
      : <MadeForSection key={`${day}:${s.store_id}:${s.request?.id || "none"}:${s.request?.status || ""}`} rid={rid} day={day} maker={store} section={s} onSaved={refresh} runNote={runNote} />)}
    {data && data.run_date === day && <PrintablePrepSheet data={data} />}
  </section>;
}

// The paper backup: the same lines with a blank Made column, for running paper side by side.
export function PrintablePrepSheet({ data }) {
  return <div className="count-print-sheet hidden print:block" aria-hidden="true">
    <div className="cps-title">{storeName(data.store_id).toUpperCase()} | BULK PREP SHEET</div>
    <div className="cps-info"><span><b>Run</b> {data.run_date} ({bulkDayGroupLabel(data.run_date)})</span><span><b>Made by</b> ____________________</span></div>
    <p className="cps-how">Amounts are in batches of the recipe; steaks and chops in pieces. Need = par − on hand (last night's Bulk count) − made, not received, rounded up to whole batches to make (whole pieces for steaks and chops). Write how many were actually made, then enter them in the app.</p>
    <table className="cps-table"><thead><tr><th>Item</th><th>Store</th><th>Par</th><th>On hand</th><th>Need</th><th>To make</th><th>Made</th><th>Comment</th></tr></thead>
      <tbody>{data.sections.flatMap(s => [<tr key={`h:${s.store_id}`} className="cps-section"><td colSpan={8}>{storeName(s.store_id).toUpperCase()} BULK</td></tr>,
        ...(s.not_counted || []).map(x => <tr key={`check:${s.store_id}:${x.product_id}`}><td colSpan={8}><b>{checkFirst(x)}</b></td></tr>),
        ...(s.checks || []).map((c, i) => <tr key={`look:${s.store_id}:${i}`}><td colSpan={8}><b>{lookFirst(c)}</b></td></tr>),
        ...s.lines.map(l => <tr key={`${s.store_id}:${l.product_id}`}><td><b>{l.name}</b>{l.not_counted_reason ? <><br /><small>{l.issue}</small></> : null}</td><td>{storeName(l.store_id)}</td>
          {pieces(l) ? <><td>{l.par != null ? `${plain(l.par)} ${l.source_unit}` : "—"}</td><td>{shown(l.on_hand_quantity, l.on_hand_base_quantity, l)}</td>
          <td>{shown(l.need_quantity, l.need_base_quantity, l)}</td></> : <><td>{inBatches(l.par_batches) ?? "—"}</td><td>{onHandText(l) ?? "—"}</td>
          <td>{inBatches(l.need_batches) ?? "—"}</td></>}<td className="cps-center">{planOf(l) ?? "—"}</td><td>_______ <small>{pieces(l) ? l.source_unit : "batches"}</small></td><td className="cps-comment"></td></tr>)])}</tbody></table>
    <p className="cps-how"><b>Run note</b> (staffing, equipment, deliveries)</p>
    <div className="cps-lines"><div /><div /></div>
    <p className="cps-foot">Paper backup for the app's Bulk prep sheet.</p>
  </div>;
}
