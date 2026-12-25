import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { bulkDayGroupLabel } from "../lib/prepTracks";
import { todayISO } from "../lib/calc";
import { nextRunDate, storeName } from "./BulkSupply";
import { clean, detail, madeText, pieces, plain, refused } from "./BulkPrepSheet";
import { Line, LookFirst, MISSING, alt, box, canMake, card, entryOf, explained, lineId, mathText, planOf } from "./BulkPrepSheetNew";

// The Bulk prep sheet for the prep tablet's own name and PIN (Jeff 2026-12-22): the same lines and amounts as the
// manager's sheet (BulkPrepSheetNew.js), one save per line. A save tells the manager what was made
// (backend/bulk_sheet_entries.py); the manager saves the production and sends the other store its share.
const isOwn = l => l.ordinal == null;

export function BulkPrepSheetStaff({ rid }) {
  const [day, setDay] = useState(() => nextRunDate()), [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0);
  useEffect(() => {
    let live = true; setError(""); setData(null);
    Promise.resolve().then(() => api.staffBulkPrepSheet(rid, day)).then(d => live && setData(d)).catch(e => live && setError(detail(e)));
    return () => { live = false; };
  }, [rid, day, epoch]);
  return <div className="space-y-4" data-testid="bulk-sheet-staff">
    <div className="flex flex-wrap justify-between items-end gap-3">
      <div><h3 className="font-display text-3xl font-bold text-jm-ink-strong">Bulk prep sheet</h3><p className="text-base text-jm-ink-2" aria-label="Bulk par group">{bulkDayGroupLabel(day)}</p></div>
      <div className="flex flex-wrap gap-2 items-center"><input aria-label="Bulk run date" type="date" className={`${box} min-h-[52px]`} value={day} onChange={e => e.target.value && setDay(e.target.value)} />
        <button type="button" className={alt} disabled={!data && !error} onClick={() => setEpoch(n => n + 1)}>Refresh</button></div>
    </div>
    {error && <p role="alert" className={`${card} p-4 text-base font-semibold text-jm-bad`}>{error}</p>}
    {!data && !error && <p role="status">Loading the Bulk prep sheet…</p>}
    {data && <Sheet key={`${day}:${epoch}`} rid={rid} day={day} data={data} />}
  </div>;
}

const warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3";
function Sheet({ rid, day, data }) {
  const share = data.sections.find(s => s.kind === "made_for") || null, lines = data.sections.flatMap(s => s.lines), saved = new Set(data.saved_products || []);
  const early = day > todayISO(), id = lineId;
  const [entered, setEntered] = useState(() => Object.fromEntries(lines.map(l => [id(l), entryOf(l)]).filter(([, e]) => e).map(([k, e]) => [k, { made: plain(e.made), reason: e.reason || "", by: e.entered_by }])));
  const [values, setValues] = useState({}), [reasons, setReasons] = useState({}), [again, setAgain] = useState({}), [errors, setErrors] = useState({}), [busy, setBusy] = useState(""), [allMath, setAllMath] = useState(false);
  // The exact entry and its key are kept until the server answers, so trying again can't enter it twice.
  const [pending, setPending] = useState({}), attempts = useRef({});

  const status = share?.request?.status;
  const closed = l => isOwn(l) ? saved.has(l.product_id) : !!status && status !== "requested";
  const locked = l => !isOwn(l) && !status;
  const nothing = l => planOf(l) === 0 && !l.issue;
  // An entry that is short now (the need went up since) opens again for its reason.
  const done = l => closed(l) || (!again[id(l)] && !pending[id(l)] && (entered[id(l)] ? explained(l, entered[id(l)]) : nothing(l)));
  const value = l => values[id(l)] ?? entered[id(l)]?.made ?? String(planOf(l) ?? 0), reason = l => reasons[id(l)] ?? entered[id(l)]?.reason ?? "";
  const forget = l => { delete attempts.current[id(l)]; setPending(x => ({ ...x, [id(l)]: false })); };

  async function save(l) {
    const k = id(l), a = attempts.current[k] = attempts.current[k] || { key: crypto.randomUUID(), body: { line_store_id: l.store_id, product_id: l.product_id, made: String(value(l)).trim(),
      ...(pieces(l) ? { made_in: "par_unit" } : { made_in: "batches", batch_base_yield: String(l.batch_base_yield) }), ...(planOf(l) != null && Number(value(l)) < planOf(l) && clean(reason(l)) ? { reason: clean(reason(l)) } : {}) } };
    setBusy(k); setErrors(x => ({ ...x, [k]: "" }));
    try {
      const r = await api.enterBulkPrepSheet(rid, day, a.body, a.key);
      if (!r?.id) throw new Error("The save wasn't confirmed.");
      forget(l); setEntered(x => ({ ...x, [k]: { made: plain(a.body.made), reason: a.body.reason || "", by: "You" } }));
      setAgain(x => ({ ...x, [k]: false })); setValues(x => { const y = { ...x }; delete y[k]; return y; }); setReasons(x => { const y = { ...x }; delete y[k]; return y; });
    } catch (e) {
      if (refused(e) || e?.response?.status === 503) forget(l); else setPending(x => ({ ...x, [k]: true }));
      setErrors(x => ({ ...x, [k]: detail(e) }));
    } finally { setBusy(""); }
  }

  const stuck = lines.filter(l => !canMake(l) && !closed(l)), todo = lines.filter(l => canMake(l) && !done(l)), finished = lines.filter(l => !stuck.includes(l) && done(l)), owner = share ? storeName(share.store_id) : "";
  const say = l => {
    const e = entered[id(l)];
    if (closed(l)) return `${e ? `${e.by} entered ${madeText(l, e.made)}. ` : ""}Your manager has saved this one.`;
    return e ? `${e.by} entered ${madeText(l, e.made)}${planOf(l) != null && Number(e.made) < planOf(l) ? ` of ${plain(planOf(l))}. ${e.reason}` : ""}` : `Nothing needed. ${mathText(l) || ""}`;
  };
  return <>
    {!data.entries_ready && <p role="alert" className={warn}>You can read the sheet, but entering what you made isn't set up yet. Tell your manager.</p>}
    {early && <p role="status" className={warn}>This is the next run. You can enter what you made on the day.</p>}
    {data.sections.filter(s => s.issue).map(s => <p key={s.store_id} role="alert" className={warn}>{storeName(s.store_id)}: {s.issue}</p>)}
    {share && !share.request && !share.issue && <p role="alert" className={warn}>{owner} hasn't sent its Bulk request for this run yet, so its lines can't be saved. Tell your manager.</p>}
    {(share?.not_counted || []).map(x => <p key={x.product_id} role="status" className={warn}>Check before prep: {x.name} for {owner}. Last night's closer {MISSING[x.reason] || "couldn't count it"}, so no amount was asked for.</p>)}
    <LookFirst sections={data.sections} />
    <div className="flex flex-wrap justify-between items-center gap-3"><h4 className="font-display text-2xl font-bold text-jm-ink-strong">{todo.length ? `${todo.length} left to make` : lines.length > stuck.length ? "All entered" : "Nothing on this run"}</h4>
      <button type="button" className={alt} aria-pressed={allMath} onClick={() => setAllMath(!allMath)}>{allMath ? "Hide the math" : "Show the math"}</button></div>
    {!todo.length && lines.length > stuck.length && <p role="status" className="text-lg text-jm-ink">Your manager checks it and signs it off.</p>}
    {!!stuck.length && <div role="alert" className={warn}>Tell your manager about {stuck.length === 1 ? "this item" : "these items"}. Nothing can be entered for {stuck.length === 1 ? "it" : "them"} yet.
      <ul className="list-disc pl-6">{stuck.map(l => <li key={id(l)}>{l.name} for {storeName(l.store_id)}: {/^Not in last night/.test(l.issue || "") ? "not counted last night" : l.issue || "needs review"}</li>)}</ul></div>}
    {todo.map(l => <Line key={id(l)} l={l} zero saved={0} value={pending[id(l)] ? attempts.current[id(l)].body.made : value(l)} onValue={v => setValues(x => ({ ...x, [id(l)]: v }))} reason={reason(l)} onReason={v => setReasons(x => ({ ...x, [id(l)]: v }))}
      entered={l.entry && !entered[id(l)] ? `${l.entry.entered_by} entered ${plain(l.entry.made)}, but the batch size has changed since. Enter it again.` : null}
      onDone={() => save(l)} off={early || locked(l) || !data.entries_ready} busy={!!busy} saving={busy === id(l)} waiting={!!pending[id(l)] && busy !== id(l)} error={errors[id(l)]} showMath={allMath} />)}
    {!!finished.length && <div className={`${card} p-4`} aria-label="Done"><h4 className="font-display text-xl font-bold text-jm-ink-strong mb-2">{finished.length} done</h4>
      {finished.map(l => <div key={id(l)} className="border-t border-jm-line py-3 flex flex-wrap justify-between items-center gap-3"><span className="text-base"><b className="text-jm-ink-strong">{l.name}</b> for {storeName(l.store_id)}<br />{say(l)}</span>
        {canMake(l) && !closed(l) && !locked(l) && !early && data.entries_ready && <button type="button" className={alt} disabled={!!busy} aria-label={`${entered[id(l)] ? "Fix" : "Made some"} ${l.name} for ${storeName(l.store_id)}`} onClick={() => setAgain(x => ({ ...x, [id(l)]: true }))}>{entered[id(l)] ? "Fix it" : "Made some"}</button>}</div>)}</div>}
  </>;
}
