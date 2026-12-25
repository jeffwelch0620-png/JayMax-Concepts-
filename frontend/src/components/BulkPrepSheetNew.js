import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { bulkDayGroupLabel } from "../lib/prepTracks";
import { todayISO } from "../lib/calc";
import { lookFirst } from "../lib/countChecks";
import { storeMark } from "../theme/storeMark";
import { SalesForecast } from "./BulkForecast";
import { CountMissed } from "./CountMissed";
import { ManifestButton, hasManifest, nextRunDate, storeName } from "./BulkSupply";
import { PrintablePrepSheet, batchesText, clean, decimal, detail, dropSave, inBatches, madeText, onHandText, pendingSave, pieces, plain, planOf, prepareOwnMade, refused, shown, signOffBody } from "./BulkPrepSheet";

// The new Bulk prep sheet (Jeff 2026-12-21, his prep sheet mockup): one large number to make per line, one
// tap when it went to plan, a reason when it came up short, and the other store's share sent once at the
// end. It reads and saves exactly what the old sheet does (BulkPrepSheet.js): this kitchen's own items as
// production, line by line; another store's as the one sign-off of its Bulk request.

export { planOf };
export const SHORT_REASONS = ["Ran out of product", "Ran out of time", "Batch came out bad"];
export const MISSING = { not_found: "couldn't find it", not_reached: "couldn't get to it", not_carried: "marked it as not carried there", no_container: "couldn't count it because its container isn't set up in the app" };

export const card = "bg-jm-surface border border-jm-line rounded-2xl";
export const go = "min-h-[60px] rounded-xl px-5 text-lg font-bold bg-jm-accent text-jm-on-accent disabled:opacity-40";
export const alt = "min-h-[52px] rounded-xl px-4 text-base font-semibold bg-jm-surface text-jm-ink-strong border-2 border-jm-line-strong disabled:opacity-40";
export const box = "rounded-xl border border-jm-line-strong bg-jm-field text-jm-ink-strong text-base p-3";
const step = l => pieces(l) ? 1 : 0.5;
export const lineId = l => `${l.store_id}:${l.ordinal ?? l.product_id}`;
const unitWord = (l, n) => pieces(l) ? l.source_unit === "each" ? "pieces" : l.source_unit : Number(n) === 1 ? "batch" : "batches";
export const canMake = l => pieces(l) ? !!l.source_unit : l.batch_base_yield != null;

// What the prep tablet entered for a line (bulk_sheet_entries.py), when it was entered at the batch size still in use.
export const entryOf = l => { const e = l.entry; return e && (pieces(l) ? e.made_in === "par_unit" : e.made_in === "batches" && Number(e.batch_base_yield) === Number(l.batch_base_yield)) ? e : null; };

const entryMark = l => l?.entry ? `${l.entry.recorded_at}|${l.entry.made}` : "";
// A short amount needs its reason; an entry made before the need went up may not have one.
export const explained = (l, e) => planOf(l) == null || Number(e.made) >= planOf(l) || !!clean(e.reason);

// What was made for the other store waits on this tablet until its share is sent, so a reload keeps it.
const shareKey = (rid, day, id) => `jm.bulkShare.v1|${rid}|${day}|${id}`;
function readShare(key) { try { const v = JSON.parse(window.localStorage.getItem(key)); return v && typeof v === "object" ? v : {}; } catch { return {}; } }
function writeShare(key, value) { try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: kept on the page only */ } }
// Shares of runs more than two weeks before the one on screen are tidied away.
function tidyShares(day) {
  const before = new Date(Date.parse(`${day}T12:00:00Z`) - 14 * 86400000).toISOString().slice(0, 10);
  try { for (let i = window.localStorage.length - 1; i >= 0; i -= 1) { const k = window.localStorage.key(i); if (k?.startsWith("jm.bulkShare.v1|") && k.split("|")[2] < before) window.localStorage.removeItem(k); } } catch { /* nothing kept */ }
}

// What the server already has for this kitchen's own items on the run day, in batches (or pieces), so a
// line saved earlier shows as done and is never entered twice.
export function recordedMade(progress, lines) {
  const own = progress?.bulk_run?.own?.lines || [];
  return Object.fromEntries(lines.map(l => {
    const base = Number(own.find(x => x.product_id === l.product_id)?.made?.base_quantity), per = Number(pieces(l) ? l.factor : l.batch_base_yield);
    return [l.product_id, base > 0 && per > 0 ? Math.round((base / per) * 100) / 100 : 0];
  }));
}

const tidy = n => String(Math.round(n * 100) / 100);
export function Stepper({ value, onChange, by, name, max, disabled }) {
  const n = Number(value) || 0, key = "w-[56px] h-[56px] rounded-xl border-2 border-jm-line-strong bg-jm-surface text-jm-ink-strong text-3xl leading-none disabled:opacity-30";
  return <span className="inline-flex items-center gap-2">
    <button type="button" className={key} aria-label={`Less ${name}`} disabled={disabled || n <= 0} onClick={() => onChange(tidy(Math.max(0, n - by)))}>−</button>
    <input aria-label={name} inputMode="decimal" className={`${box} w-[84px] h-[56px] text-center !text-2xl font-bold`} value={value} disabled={disabled} onChange={e => /^\d*\.?\d*$/.test(e.target.value) && onChange(e.target.value)} />
    <button type="button" className={key} aria-label={`More ${name}`} disabled={disabled || (max != null && n + by > max)} onClick={() => onChange(tidy(n + by))}>+</button>
  </span>;
}

export function mathText(l) {
  if (l.need_base_quantity == null) return null;
  const p = pieces(l), par = p ? `${plain(l.par)} ${l.source_unit}` : inBatches(l.par_batches), hand = p ? shown(l.on_hand_quantity, l.on_hand_base_quantity, l) : onHandText(l);
  const way = p ? shown(null, l.incoming_base_quantity, l) : inBatches(l.incoming_batches), need = p ? shown(l.need_quantity, l.need_base_quantity, l) : inBatches(l.need_batches);
  return `Par ${par ?? "not set"} − on hand ${hand ?? "not counted"}${Number(l.incoming_base_quantity) > 0 ? ` − made, not received ${way}` : ""} = need ${need ?? "unknown"}${planOf(l) != null && planOf(l) !== Number(p ? l.need_base_quantity / l.factor : l.need_batches) ? `, rounded up to ${p ? `${planOf(l)} ${unitWord(l, planOf(l))}` : batchesText(plain(l.batches))}` : ""}.`;
}

// saved: what is already recorded for this line, so only the rest is left to make. zero: 0 can be saved for this
// kitchen's own items too (the prep tablet's entries). off: shown, but nothing can be entered yet.
export function Line({ l, zero, off, entered, saved, value, onValue, reason, onReason, onDone, onCount, busy, saving, error, showMath, waiting }) {
  const plan = planOf(l) == null ? null : Math.max(0, planOf(l) - saved), name = `${l.name} for ${storeName(l.store_id)}`, n = Number(value), typedOk = decimal(value), short = plan != null && typedOk && n < plan;
  const [open, setOpen] = useState(false), [other, setOther] = useState(null), equation = mathText(l), own = l.ordinal == null && !zero;
  // This kitchen's own record is production, so there has to be some; another store's line can be 0.
  const blocked = !canMake(l), allowed = typedOk && (own ? n > 0 : true) && !blocked;
  return <div className={`${card} p-4 space-y-3`} data-testid={`make-${lineId(l)}`} aria-label={`Prep ${name}`}>
    <div className="flex flex-wrap justify-between items-center gap-4">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h4 className="text-xl font-semibold text-jm-ink-strong">{l.name}</h4>
          <span className="text-sm font-bold rounded-full px-3 py-1 text-jm-on-accent" style={{ background: storeMark(l.store_id) }}>{storeName(l.store_id)}</span></div>
        {l.issue ? <p role="alert" className="text-base font-semibold text-jm-warn mt-1">{l.issue}</p>
          : <p className="text-lg text-jm-ink">Make <strong className="text-[40px] leading-none text-jm-ink-strong" data-testid="to-make">{plain(plan)}</strong> {saved > 0 ? "more " : ""}{unitWord(l, plan)}{saved > 0 ? `. ${madeText(l, saved)} already saved.` : ""}</p>}
        {entered && <p className="text-base font-semibold text-jm-ink-strong mt-1">{entered}</p>}
        {onCount && <button type="button" className={`${alt} mt-2`} aria-label={`Count ${l.name} now`} disabled={busy || waiting} onClick={onCount}>Count it now</button>}
        {!!equation && !showMath && <button type="button" className="min-h-[44px] text-base font-semibold text-jm-accent underline" aria-expanded={open} onClick={() => setOpen(!open)}>Why {planOf(l) ?? "this"}?</button>}</div>
      {!blocked && !off && <div className="flex flex-wrap items-center gap-3"><Stepper value={value} by={step(l)} name={`Made ${name}`} disabled={busy || waiting} onChange={v => { onReason(""); setOther(null); onValue(v); }} />
        {waiting ? <button type="button" className={go} disabled={busy} onClick={onDone}>Try the same save again</button>
          : <button type="button" className={go} disabled={busy || !allowed || (short && !clean(reason))} onClick={onDone}>{saving ? "Saving…" : plan > 0 && n === plan ? `Made all ${plain(plan)}` : `Save ${value || "0"}`}</button>}</div>}
    </div>
    {(showMath || open) && equation && <p className="text-base text-jm-ink-2">{equation}</p>}
    {short && !waiting && !off && (own && n === 0 ? <p className="text-base text-jm-ink-2">None made? Leave this line open. It stays on the list as not made.</p>
      : <div role="group" aria-label={`Why short ${name}`} className="flex flex-wrap items-center gap-2 rounded-xl bg-jm-warn-soft p-3"><b className="text-base text-jm-warn">{plain(plan - n)} short. Why?</b>
        {SHORT_REASONS.map(r => <button type="button" key={r} className={`${alt} ${reason === r ? "!bg-jm-accent !text-jm-on-accent" : ""}`} aria-pressed={reason === r} disabled={busy} onClick={() => { setOther(null); onReason(reason === r ? "" : r); }}>{r}</button>)}
        <button type="button" className={alt} aria-pressed={other != null} disabled={busy} onClick={() => { setOther(""); onReason(""); }}>Something else</button>
        {other != null && <input aria-label={`Reason ${name}`} className={`${box} flex-1 min-w-[200px]`} maxLength={300} value={other} onChange={e => { setOther(e.target.value); onReason(e.target.value); }} />}</div>)}
    {waiting && <p role="alert" className="text-base font-semibold text-jm-warn">This save wasn't confirmed. Trying again sends the same record; it can't be saved twice.</p>}
    {error && <p role="alert" className="text-base font-semibold text-jm-bad">{error}</p>}
  </div>;
}

// Numbers on the counts these amounts come from that look wrong. Said above the lines, because one that is too high
// leaves an item with nothing to make, down in the list of what is done.
export const LookFirst = ({ sections }) => sections.flatMap(s => (s.checks || []).map((c, i) => <p key={`${s.store_id}:${i}`} role="status" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">{lookFirst(c, storeName(s.store_id))}</p>));

export function BulkPrepSheetNew({ rid, initialDay }) {
  const [day, setDay] = useState(() => initialDay || nextRunDate()), [data, setData] = useState(null), [progress, setProgress] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [counting, setCounting] = useState(null), [stale, setStale] = useState(false), [moved, setMoved] = useState(false), [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true; setError(""); setData(null); setProgress(null); setStale(false);
    Promise.all([api.bulkPrepSheet(rid, day), Promise.resolve().then(() => api.prepProgress(rid, day, "bulk")).catch(() => ({ failed: true }))])
      .then(([sheet, made]) => { if (live) { setProgress(made); setData(sheet); } }).catch(e => live && setError(detail(e)));
    return () => { live = false; };
  }, [rid, day, epoch]);
  // After a missed item is counted the sheet's amounts are read again in place, so what is typed on it stays. The
  // other store's lines belong to one request; when that was sent again meanwhile, the sheet starts over.
  const requestId = d => d.sections.find(s => s.kind === "made_for")?.request?.id;
  const reread = () => { setStale(false); api.bulkPrepSheet(rid, day).then(d => {
    if (data && requestId(data) && requestId(data) !== requestId(d)) setEpoch(n => n + 1);
    else setData(was => was && was.run_date === d.run_date && was.store_id === d.store_id ? d : was);
  }).catch(() => setStale(true)); };
  // The sheet stays underneath while a missed item is counted.
  return <>
   {counting && <CountMissed rid={rid} eventId={counting} onClose={() => { setCounting(null); reread(); }} />}
   <div className="space-y-4" data-testid="bulk-sheet-new" hidden={!!counting}>
    <div className="flex flex-wrap justify-between items-end gap-3">
      <div><h3 className="font-display text-3xl font-bold text-jm-ink-strong">Bulk prep sheet</h3><p className="text-base text-jm-ink-2" aria-label="Bulk par group">{bulkDayGroupLabel(day)}</p></div>
      <div className="flex flex-wrap gap-2 items-center"><input aria-label="Bulk run date" type="date" className={`${box} min-h-[52px]`} value={day} disabled={saving} onChange={e => { if (e.target.value) { setMoved(false); setDay(e.target.value); } }} />
        <button type="button" className={alt} disabled={saving || (!data && !error)} onClick={() => { setMoved(false); setEpoch(n => n + 1); }}>Refresh</button>
        <button type="button" className={alt} disabled={!data} onClick={() => window.print()}>Print paper backup</button></div>
    </div>
    {error && <p role="alert" className={`${card} p-4 text-base font-semibold text-jm-bad`}>{error}</p>}
    {!data && !error && <p role="status">Loading the Bulk prep sheet…</p>}
    {stale && data && <div role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 flex flex-wrap justify-between items-center gap-3"><span>Couldn't read the amounts again, so the item you just counted may still show as not counted. What you typed is still here.</span>
      <button type="button" className={alt} onClick={reread}>Try again</button></div>}
    {moved && data && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">The sheet was read again: an amount from the prep tablet changed, or someone already saved an item. Check what's left, then save.</p>}
    {data && <Sheet key={`${day}:${epoch}`} rid={rid} day={day} data={data} progress={progress} onSent={() => { setMoved(false); setEpoch(n => n + 1); }} onMoved={() => { setMoved(true); setEpoch(n => n + 1); }} onSaved={() => setMoved(false)} onBusy={setSaving} onCount={day === todayISO() ? setCounting : null} />}
    {data && <PrintablePrepSheet data={data} />}
   </div>
  </>;
}

function Sheet({ rid, day, data, progress, onSent, onMoved, onSaved, onBusy, onCount }) {
  const own = data.sections.find(s => s.kind === "own"), share = data.sections.find(s => s.kind === "made_for") || null, request = share?.request || null, sendable = request?.status === "requested";
  const ownLines = own?.lines || [], theirs = share?.lines || [], lines = [...ownLines, ...theirs], owner = share ? storeName(share.store_id) : "", here = storeName(data.store_id);
  const who = api.currentSession?.()?.user?.name || "the signed-in manager";
  const key = request ? shareKey(rid, day, request.id) : null;
  const [kept] = useState(() => { tidyShares(day); return key && sendable ? readShare(key) : {}; });
  const text = map => Object.fromEntries(Object.entries(map && typeof map === "object" ? map : {}).filter(([, v]) => typeof v === "string"));
  const [recorded, setRecorded] = useState(() => recordedMade(progress, ownLines)), [pending, setPending] = useState(() => Object.fromEntries(ownLines.map(l => [l.product_id, pendingSave(rid, day, l.product_id)]).filter(([, v]) => v)));
  const [values, setValues] = useState(() => text(kept.values)), [reasons, setReasons] = useState(() => text(kept.reasons)), [stay, setStay] = useState(() => text(kept.stay)), [pack, setPack] = useState(() => text(kept.pack));
  // A line this tablet kept as done opens again when it is now short with no reason, so it can't be sent that way.
  const [ready, setReady] = useState(() => { const was = kept.ready && typeof kept.ready === "object" ? kept.ready : {}; return { ...was, ...Object.fromEntries(theirs.filter(l => was[lineId(l)] && !explained(l, { made: text(kept.values)[lineId(l)], reason: text(kept.reasons)[lineId(l)] })).map(l => [lineId(l), false])) }; }), [again, setAgain] = useState({});
  const [handoff, setHandoff] = useState(kept.handoff === "pickup" ? "pickup" : "delivery"), [note, setNote] = useState(typeof kept.note === "string" ? kept.note : "");
  const [tab, setTab] = useState("all"), [page, setPage] = useState("list"), [allMath, setAllMath] = useState(false), [busy, setBusy] = useState(""), [errors, setErrors] = useState({}), [error, setError] = useState("");
  const setup = useRef(null), signOff = useRef(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);   // leaving the sheet stops a run of saves
  useEffect(() => { onBusy(!!busy); return () => onBusy(false); }, [busy, onBusy]);   // the run date and Refresh wait for a save
  // Saves left unconfirmed before this page loaded: the server may have them, and then they are in "recorded" already.
  const earlier = useRef(new Set(Object.keys(pending)));
  useEffect(() => { if (key && sendable) writeShare(key, { values, reasons, stay, pack, ready, handoff, note }); }, [key, sendable, values, reasons, stay, pack, ready, handoff, note]);

  const isOwn = l => l.ordinal == null, id = lineId;
  // A line starts on the number to make (the rest of it, when some is already saved).
  // When the prep tablet entered what was made, the line starts on that amount and its reason instead.
  // What the manager typed on a line is theirs: then the entry only shows beside it, and its reason isn't borrowed.
  const entry = l => isOwn(l) && recorded[l.product_id] > 0 ? null : entryOf(l), typed = l => values[id(l)] !== undefined || reasons[id(l)] !== undefined;
  const asEntered = l => !!entry(l) && !typed(l) && explained(l, entry(l));
  const reason = l => reasons[id(l)] ?? (typed(l) ? "" : entry(l)?.reason) ?? "", isReady = l => ready[id(l)] ?? asEntered(l);
  const value = l => values[id(l)] ?? (entry(l) ? plain(entry(l).made) : null) ?? String(planOf(l) == null ? 0 : Math.max(0, planOf(l) - (isOwn(l) ? recorded[l.product_id] || 0 : 0)));
  const nothing = l => planOf(l) === 0 && !l.issue && !(Number(entry(l)?.made) > 0);
  const done = l => !again[id(l)] && !(isOwn(l) && pending[l.product_id]) && (isOwn(l) ? recorded[l.product_id] > 0 || nothing(l) : !sendable || isReady(l) || nothing(l));
  const made = l => isReady(l) || again[id(l)] ? value(l) : "0";
  const reset = () => { signOff.current = null; setError(""); };
  const put = (set, l, v) => { reset(); set(x => ({ ...x, [id(l)]: v })); };

  // Before an entry is used, the sheet and what is recorded are read again: a corrected entry, or an item someone else
  // saved meanwhile, puts the sheet back on the current amounts instead of saving an old one or a second time.
  async function current(of) {
    const own = of.some(isOwn), [now, done] = await Promise.all([api.bulkPrepSheet(rid, day), own ? api.prepProgress(rid, day, "bulk") : null]);
    if (own && !done?.bulk_run?.own?.lines) throw new Error("Couldn't check what is already saved for this run. Try again.");
    const found = Object.fromEntries(now.sections.flatMap(s => s.lines).map(l => [id(l), l])), kept = own ? recordedMade(done, ownLines) : {};
    return of.every(l => entryMark(found[id(l)]) === entryMark(l) && (!isOwn(l) || (kept[l.product_id] || 0) === (recorded[l.product_id] || 0)));
  }
  // false when the sheet moved or was left, so a run of saves stops.
  async function saveOwn(l) {
    setBusy(id(l)); setErrors(x => ({ ...x, [id(l)]: "" }));
    try {
      let a = pending[l.product_id];
      if (!a && (l.entry || (data.entries_ready && progress?.bulk_run?.own?.lines))) {
        const same = await current([l]);
        if (!mounted.current) return false;
        if (!same) { onMoved(); return false; }
      }
      if (!a) {
        setup.current = setup.current || await api.nativePrepBatchSetup(rid);
        const amount = value(l), plan = Math.max(0, (planOf(l) ?? 0) - (recorded[l.product_id] || 0));
        const comment = clean(reason(l)) && `${plain(amount)} of ${plain(plan)} made: ${clean(reason(l))}`, by = entry(l) && Number(entry(l).made) === Number(amount) ? entry(l).entered_by : who;
        a = await prepareOwnMade({ rid, day, l, made: amount, who: by, comment, runNote: note, setup: setup.current });
        if (!mounted.current) { dropSave(rid, day, l.product_id); return false; }   // left before it was sent: nothing to repeat
        setPending(x => ({ ...x, [l.product_id]: a }));
      }
      const r = await api.saveNativePrepBatch(rid, a.body, a.key);
      if (!r?.event?.id) throw new Error("The save wasn't confirmed.");
      dropSave(rid, day, l.product_id); setPending(x => { const y = { ...x }; delete y[l.product_id]; return y; });
      if (earlier.current.has(l.product_id)) {
        const now = await api.prepProgress(rid, day, "bulk").catch(() => null);
        if (!now) { onSent(); return false; }   // saved; the page reads what is recorded again rather than guess it
        earlier.current.delete(l.product_id); setRecorded(x => ({ ...x, [l.product_id]: recordedMade(now, ownLines)[l.product_id] }));
      } else setRecorded(x => ({ ...x, [l.product_id]: Math.round(((x[l.product_id] || 0) + Number(a.made)) * 100) / 100 }));
      setAgain(x => ({ ...x, [id(l)]: false })); setValues(x => { const y = { ...x }; delete y[id(l)]; return y; });
      onSaved();
    } catch (e) {
      if (refused(e)) { earlier.current.delete(l.product_id); dropSave(rid, day, l.product_id); setPending(x => { const y = { ...x }; delete y[l.product_id]; return y; }); }
      setErrors(x => ({ ...x, [id(l)]: detail(e) }));
    } finally { setBusy(""); }
    return mounted.current;
  }
  // This kitchen's own items the prep tablet entered, still as entered: saved together, one record each.
  // Offered only when what is already recorded could be read, so nothing saved earlier is saved again.
  const tablet = !progress?.bulk_run?.own?.lines ? [] : ownLines.filter(l => !done(l) && !pending[l.product_id] && !again[id(l)] && canMake(l) && Number(entry(l)?.made) > 0 && asEntered(l));
  const names = of => [...new Set(of.filter(Boolean))].join(" and ");
  async function saveTablet() {
    for (const l of tablet) if (!(await saveOwn(l))) return;   // each is checked just before it is saved
  }
  const enteredText = l => l.entry && !(isOwn(l) && recorded[l.product_id] > 0) ? entry(l) ? `${entry(l).entered_by} entered ${madeText(l, plain(entry(l).made))}${entry(l).reason ? `. ${entry(l).reason}` : ""}` : `${l.entry.entered_by} entered ${plain(l.entry.made)}, but the batch size has changed since. Ask what was made.` : null;
  function finish(l) {
    if (isOwn(l)) { saveOwn(l); return; }
    reset(); onSaved(); setValues(x => ({ ...x, [id(l)]: value(l) })); setReasons(x => ({ ...x, [id(l)]: reason(l) })); setReady(x => ({ ...x, [id(l)]: true })); setAgain(x => ({ ...x, [id(l)]: false }));
    if (Number(stay[id(l)] || 0) > Number(value(l))) setStay(x => ({ ...x, [id(l)]: "0" }));
  }
  function reopen(l) { reset(); setAgain(x => ({ ...x, [id(l)]: true })); setReady(x => ({ ...x, [id(l)]: false })); if (isOwn(l)) setReasons(x => ({ ...x, [id(l)]: "" })); }

  const packaging = l => pack[id(l)] ?? (Number(made(l)) > 0 ? madeText(l, made(l)) : "");
  const open = theirs.filter(l => !done(l)), sending = theirs.filter(l => Number(made(l)) > 0);
  async function send() {
    setBusy("send"); setError("");
    try {
      if (!signOff.current) {
        const same = await current(theirs);
        if (!mounted.current) return;
        if (!same) { onMoved(); return; }
        const by = pick => Object.fromEntries(theirs.map(l => [l.ordinal, pick(l)]));
        const short = l => { const plan = planOf(l), n = Number(made(l)); return clean(reason(l)) && plan != null && n < plan ? `${plain(n)} of ${planOf(l)} made: ${clean(reason(l))}` : ""; };
        const body = signOffBody({ request, lines: theirs, handoff, who: names(sending.map(l => entry(l) && Number(entry(l).made) === Number(made(l)) ? entry(l).entered_by : who)) || who, made: by(made), kept: by(l => stay[id(l)] || "0"), packaging, comments: by(short), runNote: note });
        const p = await api.previewBulkSheetSignOff(rid, day, body);
        signOff.current = { key: crypto.randomUUID(), body: p.step };
      }
      const r = await api.signBulkStep(rid, request.id, signOff.current.body, signOff.current.key);
      if (!r?.request?.id) throw new Error("The send wasn't confirmed. Try again; it can't be sent twice.");
      signOff.current = null; try { window.localStorage.removeItem(key); } catch { /* nothing kept */ }
      onSent();
    } catch (e) { if (refused(e)) signOff.current = null; setError(detail(e)); }
    finally { setBusy(""); }
  }

  const shownLines = lines.filter(l => tab === "all" || (tab === "own") === isOwn(l)), todo = shownLines.filter(l => !done(l)), finished = shownLines.filter(done);
  const tabs = [["all", "Everything", lines], ["own", here, ownLines], ...(share ? [["share", `For ${owner}`, theirs]] : [])];
  const status = l => {
    if (isOwn(l)) return recorded[l.product_id] > 0 ? `Saved: ${madeText(l, recorded[l.product_id])} made${planOf(l) > recorded[l.product_id] ? ` of ${planOf(l)}` : ""}` : `Nothing needed. ${mathText(l) || ""}`;
    if (!sendable) return l.sent_base_quantity != null ? `Sent ${plain(l.sent_base_quantity)} ${l.base_unit}${Number(l.held_base_quantity) ? `, ${plain(l.held_base_quantity)} ${l.base_unit} kept here` : ""}` : "Not sent yet";
    return isReady(l) ? `Made ${madeText(l, made(l))}${planOf(l) != null && Number(made(l)) < planOf(l) ? ` of ${planOf(l)}. ${clean(reason(l))}` : ""}. ${ready[id(l)] == null ? `Entered by ${entry(l).entered_by}. ` : entry(l) && Number(entry(l).made) !== Number(made(l)) ? `${enteredText(l)}. ` : ""}Not sent yet.` : `Nothing needed. ${mathText(l) || ""}`;
  };

  if (page === "send" && sendable) return <section className={`${card} p-5 space-y-4`} aria-label={`Send ${owner} share`}>
    <h4 className="font-display text-2xl font-bold text-jm-ink-strong">Send {owner} their Bulk</h4>
    <p className="text-base text-jm-ink-2">Everything made for {owner} goes, unless some stays at {here} for them. Made = sent + kept here.</p>
    {!!open.length && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">{open.length} {open.length === 1 ? "line is" : "lines are"} still open: {open.map(l => l.name).join(", ")}. Finish {open.length === 1 ? "it" : "them"} first, or save 0 with a reason.</p>}
    {sending.map(l => { const n = Number(made(l)), k = Number(stay[id(l)] || 0); return <div key={id(l)} className="border-t border-jm-line pt-3 flex flex-wrap justify-between items-center gap-3">
      <span className="text-base"><b className="text-lg text-jm-ink-strong">{l.name}</b><br />Made {plain(n)} = {plain(Math.max(0, n - k))} sent + {plain(k)} kept here ({unitWord(l, 2)}){planOf(l) != null && n < planOf(l) ? `. ${plain(planOf(l) - n)} short: ${clean(reason(l)).toLowerCase()}` : ""}</span>
      <span className="flex flex-wrap gap-3 items-end"><label className="text-sm font-semibold text-jm-ink-2">Packed as<br /><input aria-label={`Packed as ${l.name}`} className={`${box} min-h-[56px] w-[200px]`} maxLength={200} value={packaging(l)} disabled={!!busy} onChange={e => put(setPack, l, e.target.value)} /></label>
        <span className="text-sm font-semibold text-jm-ink-2">Kept at {here}<br /><Stepper value={stay[id(l)] ?? "0"} by={step(l)} name={`Kept ${l.name}`} max={n} disabled={!!busy} onChange={v => put(setStay, l, Number(v) > n ? String(n) : v)} /></span></span>
    </div>; })}
    <div className="border-t border-jm-line pt-3 flex flex-wrap items-center gap-2" role="group" aria-label="How it gets there"><b className="text-base mr-2">How does it get there?</b>
      {[["delivery", "Delivered"], ["pickup", "Ready for pickup"]].map(([k, t]) => <button type="button" key={k} className={`${alt} ${handoff === k ? "!bg-jm-accent !text-jm-on-accent" : ""}`} aria-pressed={handoff === k} disabled={!!busy} onClick={() => { reset(); setHandoff(k); }}>{t}</button>)}</div>
    {error && <p role="alert" className="rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3">{error}</p>}
    <div className="flex flex-wrap gap-3"><button type="button" className={go} disabled={!!busy || !!open.length || sending.some(l => !clean(packaging(l)))} onClick={send}>{busy ? "Sending…" : signOff.current ? "Send the same again" : sending.length ? `Send to ${owner}` : "Record that nothing was made"}</button>
      <button type="button" className={alt} disabled={!!busy} onClick={() => setPage("list")}>Back to the sheet</button></div>
  </section>;

  return <>
    {progress?.failed && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">Couldn't check what was already saved for this run. Look in Production before saving a line someone may have saved earlier.</p>}
    {own?.issue && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">{here}: {own.issue}</p>}
    {share?.issue && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">{owner}: {share.issue}</p>}
    {share && !request && !share.issue && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">{owner} hasn't sent its Bulk request for this run yet, so {owner} numbers come from last night's count. {owner} has to send it (Bulk page, Send the count) before these lines can be saved.</p>}
    {(share?.not_counted || []).map(x => <p key={x.product_id} role="status" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">Check before prep: {x.name} for {owner}. Last night's closer {MISSING[x.reason] || "couldn't count it"}, so no amount was asked for.</p>)}
    <LookFirst sections={data.sections} />
    {data.sections.map(s => <SalesForecast key={s.store_id} section={s} />)}
    <nav className="grid gap-2 grid-cols-3" aria-label="Whose Bulk">{tabs.map(([k, t, all]) => <button type="button" key={k} aria-current={tab === k} onClick={() => setTab(k)} className={`min-h-[60px] rounded-xl px-3 py-2 text-left border-2 ${tab === k ? "border-jm-accent bg-jm-accent-soft" : "border-jm-line bg-jm-surface"}`}>
      <b className="block text-base text-jm-ink-strong">{t}</b><small className="text-sm text-jm-ink-2">{all.filter(done).length} of {all.length} done</small></button>)}</nav>
    <div className="flex flex-wrap justify-between items-center gap-3"><h4 className="font-display text-2xl font-bold text-jm-ink-strong">{todo.length ? `${todo.length} left to make` : lines.length ? "All done" : "Nothing on this run"}</h4>
      <button type="button" className={alt} aria-pressed={allMath} onClick={() => setAllMath(!allMath)}>{allMath ? "Hide the math" : "Show the math"}</button></div>
    {tablet.length > 0 && <div className={`${card} p-4 flex flex-wrap justify-between items-center gap-3`} aria-label="Entered on the prep tablet"><span className="text-base"><b className="text-jm-ink-strong">{names(tablet.map(l => entry(l).entered_by))}</b> entered {tablet.length} of {here}'s {ownLines.length} items. Check the amounts below, then save them.</span>
      <button type="button" className={go} disabled={!!busy} onClick={saveTablet}>{busy ? "Saving…" : `Save ${tablet.length === 1 ? "that item" : `those ${tablet.length} items`}`}</button></div>}
    {todo.map(l => isOwn(l) || sendable ? <Line key={id(l)} l={l} value={pending[l.product_id] && isOwn(l) ? pending[l.product_id].made : value(l)} onValue={v => put(setValues, l, v)} reason={reason(l)} entered={enteredText(l)} onReason={v => put(setReasons, l, v)} onDone={() => finish(l)}
      onCount={onCount && isOwn(l) && l.not_counted_reason && own?.count?.id && !(recorded[l.product_id] > 0) ? () => onCount(own.count.id) : null}
      saved={isOwn(l) ? recorded[l.product_id] || 0 : 0} busy={!!busy} saving={busy === id(l)} waiting={isOwn(l) && !!pending[l.product_id] && busy !== id(l)} error={errors[id(l)]} showMath={allMath} /> : null)}
    <label className={`${card} p-4 block text-base font-semibold text-jm-ink-strong`}>Run note (staffing, equipment, deliveries)<textarea aria-label="Run note" rows={2} maxLength={500} className={`${box} w-full mt-1 font-normal`} value={note} onChange={e => { reset(); setNote(e.target.value); }} placeholder="Goes with each line saved after you write it" /></label>
    {!!finished.length && <div className={`${card} p-4`} aria-label="Done"><h4 className="font-display text-xl font-bold text-jm-ink-strong mb-2">{finished.length} done</h4>
      {finished.map(l => <div key={id(l)} className="border-t border-jm-line py-3 flex flex-wrap justify-between items-center gap-3"><span className="text-base"><b className="text-jm-ink-strong">{l.name}</b> for {storeName(l.store_id)}<br />{status(l)}</span>
        {canMake(l) && (isOwn(l) || sendable) && <button type="button" className={alt} aria-label={`${isOwn(l) || nothing(l) ? "Made more" : "Fix"} ${l.name} for ${storeName(l.store_id)}`} onClick={() => reopen(l)}>{isOwn(l) || nothing(l) ? "Made more" : "Fix it"}</button>}</div>)}</div>}
    {share && request && <div className={`${card} p-4 flex flex-wrap justify-between items-center gap-3`} aria-label={`${owner} share`}>
      <span className="text-base"><b className="text-jm-ink-strong">{owner} share:</b> {request.status === "requested" ? `${theirs.length - open.length} of ${theirs.length} lines done, not sent yet` : request.status === "sent" ? `sent, waiting for ${owner} to accept` : request.status}</span>
      <span className="flex flex-wrap gap-2">{hasManifest(request) && <ManifestButton rid={rid} request={{ ...request, store_id: share.store_id, run_date: day, kind: "scheduled" }} />}
        {sendable && <button type="button" className={go} onClick={() => { reset(); setPage("send"); }}>Send {owner} their Bulk</button>}</span></div>}
  </>;
}
