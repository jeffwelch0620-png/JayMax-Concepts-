import React, { useEffect, useRef, useState } from "react";
import { BULK_MADE_AT, prepTracks } from "../lib/prepTracks";
import { amountText, clashes, DAYS, isMoreThanZero, isZeroOrMore, itemOf, lookText, many, MEASURES, measured, parText, prepItems, readPrepSetup, same, savePrepItem, STANDARD, times, TRACK_NAME, unitName, unitsLike } from "../lib/prepSetup";
import { useRetainedDraft } from "../lib/saveIntegrity";
import { errorText } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";

// Prep items (Jeff 2026-12-22, step 4 of the new screens): "Batch sizes, containers and pars by day." A list, then one
// page per item with one Save. lib/prepSetup.js saves the records behind it in the order the server needs.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", label = "text-base font-semibold text-jm-ink-strong";
const SCHEDULES = [{ id: "daily", label: "Fill up to a par" }, { id: "recurring", label: "The same amount on set days" }, { id: "on_demand", label: "Only when it's asked for" }];
const RUN = { bulk: ["Tuesday run", "Friday run"], other: ["Monday to Thursday", "Friday to Sunday"] };
const storeName = { rudds: "Rudd's", berts: "Bert's", papa: "Papa's" };

const measuresOf = base => Object.keys(MEASURES[base] || { [base]: "1" });
const rowOf = (unit, factor, base) => { const m = measured(factor, base); return { unit, quantity: m.quantity, measure: m.unit, was: unit }; };
export function formOf(item) {
  const p = item.pars, m = item.batch && measured(item.batch.base, item.base);
  return { name: item.name, base: item.base, on: item.on, track: p?.track || "daily", schedule: p?.schedule || "daily", unit: p?.unit || "", weekday: p?.weekday ?? "", weekend: p?.weekend ?? "", days: p?.days || [], fixed: p?.fixed ?? "", daily: p?.daily || null,
    batch: m ? { quantity: m.quantity, measure: m.unit } : { quantity: "", measure: measuresOf(item.base)[0] }, containers: Object.keys(item.units).filter(u => u !== "batch" && !STANDARD.includes(u)).sort().map(u => rowOf(u, item.units[u].factor, item.base)), lines: item.lines, note: "" };
}
const BLANK = base => ({ name: "", base, on: true, track: "daily", schedule: "daily", unit: measuresOf(base)[0], weekday: "", weekend: "", days: [], fixed: "", daily: null, batch: { quantity: "", measure: measuresOf(base)[0] }, containers: [], lines: [], note: "" });
const baseOf = (row, base) => times(row.quantity, MEASURES[base]?.[row.measure] || "1");
const linesKey = ls => JSON.stringify(ls.map(l => [l.kind, l.code, Number(l.quantity), l.unit]));
// A Bulk item has pars for the two runs and pars for each day, and the store uses one kind. The other kind is asked for
// only when its numbers were in a unit that isn't the par's unit any more.
const other = (item, f, nums) => !!item?.pars && item.pars.track === "bulk" && f.unit !== item.pars.unit && (nums(item.pars) || []).some(v => Number(v) !== 0);
const toPar = f => f.schedule === "daily", showsDaily = (f, mode, item) => toPar(f) && f.track === "bulk" && (mode === "daily" || other(item, f, p => p.daily));
const showsRuns = (f, mode, item) => toPar(f) && (f.track !== "bulk" || mode !== "daily" || other(item, f, p => [p.weekday, p.weekend]));
export const tidy = u => u.trim().toLowerCase().replace(/\s+/g, " ");

// What the page would save: what differs from the item as it was opened, and anything an earlier press of Save already
// sent (tried), so putting a number back undoes that too. Returns { want } or { problem }. names: every other item's.
export function wantOf(item, f, mode, tried = [], names = []) {
  const want = {}, say = problem => ({ problem }), was = item && formOf(item), sent = k => tried.some(t => t[k] !== undefined);
  const name = item && f.name === was.name ? item.name : f.name.trim(); if (!name) return say("Type a name.");
  if (!item || name !== item.name || sent("name")) { want.name = name; if (names.some(n => n.toLowerCase() === name.toLowerCase())) return say(`${name} is on the list already. Pick another name.`); }
  if (!item) want.base = f.base;
  const seen = new Set(), units = {};
  for (const c of f.containers) {
    const unit = c.was || tidy(c.unit), old = c.was && was?.containers.find(x => x.was === c.was);
    if (!unit) return say("Name each container, like half pan or bucket.");
    if (unit === "batch" || STANDARD.includes(unit)) return say(`"${unit}" is already a measure here. Pick another name for that container.`);
    if (seen.has(unit) || (!c.was && item?.units[unit])) return say(`${unit} is on the list twice.`); seen.add(unit);
    const touched = tried.some(t => t.units?.[unit] !== undefined); if (old && !touched && old.quantity === c.quantity && old.measure === c.measure) continue;
    if (!isMoreThanZero(c.quantity)) return say(`Type how much a ${unit} holds.`);
    const size = baseOf(c, f.base); if (touched || !item?.units[unit] || !same(item.units[unit].factor, size)) units[unit] = size;
  }
  for (const u of Object.keys(item?.units || {})) if (tried.some(t => t.units?.[u] !== undefined) && units[u] === undefined) units[u] = item.units[u].factor;
  if (Object.keys(units).length) want.units = units;
  if (f.batch.quantity !== "" || item?.batch || f.on) {
    if (sent("batch") || !item?.batch || f.batch.quantity !== was.batch.quantity || f.batch.measure !== was.batch.measure) {
      if (!isMoreThanZero(f.batch.quantity)) return say("Type how much one batch makes.");
      const base = baseOf(f.batch, f.base); if (sent("batch") || !item?.batch || !same(item.batch.base, base)) want.batch = { base, quantity: f.batch.quantity.trim(), unit: f.batch.measure };
    }
    if (!f.lines.length) return say("Add what goes into a batch.");
    if (sent("lines") || !item?.recipe || linesKey(f.lines) !== linesKey(item.lines)) {
      for (const l of f.lines) { if (!l.code) return say("Pick each thing that goes in, or take the empty line off."); if (!isMoreThanZero(l.quantity)) return say(`Type how much ${l.name} goes into a batch.`); }
      want.lines = f.lines;
    }
  }
  if (!f.on) { if (item?.on || sent("plan")) want.plan = "off"; }
  else {
    if (!f.unit) return say("Pick what the par is counted in.");
    const recurring = f.schedule === "recurring", daily = f.track === "bulk" && toPar(f) ? f.daily : null, [a, b] = RUN[f.track === "bulk" ? "bulk" : "other"];
    if (showsRuns(f, mode, item)) { if (!isZeroOrMore(f.weekday)) return say(`Type the par for ${a}. Zero is fine.`); if (!isZeroOrMore(f.weekend)) return say(`Type the par for ${b}. Zero is fine.`); }
    if (recurring && !f.days.length) return say("Pick the days it's made."); if (recurring && !isMoreThanZero(f.fixed)) return say("Type how much to make on those days.");
    if (showsDaily(f, mode, item)) for (let i = 0; i < 7; i += 1) if (!isZeroOrMore(daily?.[i])) return say(`Type the par for ${DAYS[i]}. Zero is fine.`);
    const plan = { track: f.track, schedule: f.schedule, unit: f.unit, weekday: isZeroOrMore(f.weekday) ? f.weekday.trim() : "0", weekend: isZeroOrMore(f.weekend) ? f.weekend.trim() : "0", days: recurring ? f.days : [], fixed: recurring ? f.fixed.trim() : null, daily: daily ? daily.map(v => v.trim()) : null };
    const old = item?.on && item.pars, eq = (x, y) => (x || []).length === (y || []).length && (x || []).every((v, i) => Number(v) === Number(y[i]));
    const match = old && old.track === plan.track && old.schedule === plan.schedule && old.unit === plan.unit && (!toPar(f) || (same(old.weekday, plan.weekday) && same(old.weekend, plan.weekend))) && eq([...old.days].sort(), [...plan.days].sort()) && same(old.fixed, plan.fixed) && eq(old.daily, plan.daily);
    if (!match || sent("plan")) want.plan = plan;
  }
  if (Object.keys(want).length && f.note.trim()) want.note = f.note;
  return { want };
}

export function PrepItemsPage({ rid, drafts, showToast }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [said, setSaid] = useState(""), [busy, setBusy] = useState(""), [find, setFind] = useState(""), [track, setTrack] = useState("all"), [epoch, setEpoch] = useState(0);
  // What's typed on an item stays when another page is opened. id null is a new item.
  const [edit, setEdit, doneWith] = useRetainedDraft(`prep-item:${rid}`, null, drafts), reads = useRef(0), live = useRef(true), top = useRef(null);
  const [viewing, setViewing] = useState(null), [leaving, setLeaving] = useState(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { const n = ++reads.current; readPrepSetup(rid).then(d => { if (live.current && n === reads.current) setData(d); }).catch(e => live.current && n === reads.current && setError(`Couldn't read the prep items: ${errorText(e)}. Anything shown below may be out of date.`)); }, [rid, epoch]);
  const open = edit ? edit.id || "new" : viewing;
  useEffect(() => { top.current?.scrollIntoView?.({ block: "start" }); }, [open]);
  const refresh = () => { setError(""); setSaid(""); setEpoch(n => n + 1); };
  const close = () => { if (edit) doneWith(edit, null); setViewing(null); setLeaving(false); setError(""); };
  const go2 = item => { setViewing(item.id); setSaid(""); setError(""); setLeaving(false); };
  // Runs the save; what already landed is never sent twice, so pressing Save again carries on.
  async function save(job, name) {
    setBusy("Saving…"); setError(""); setSaid(""); reads.current += 1;
    try {
      const r = await savePrepItem(rid, job, { onPart: part => live.current && setBusy(`Saving ${part}…`) });
      if (job.form) doneWith(job.form, null);
      if (!live.current) { showToast?.(`${name} is saved.`); return true; }
      const waits = prepItems(r.data).filter(i => i.on && i.look && i.id !== r.item.id && r.item.usedBy.includes(i.name));
      setData(r.data); setViewing(null); setLeaving(false); setSaid(`${r.item.name} is saved.${waits.length ? ` ${waits.map(i => i.name).join(", ")} ${waits.length === 1 ? "is" : "are"} made with it and ${waits.length === 1 ? "needs" : "need"} a look below.` : ""}`); return true;
    } catch (e) {
      // A new item that got its name saved is an item now: the rest of the save goes on with it.
      if (job.form && !e.stop) setEdit(f => f && ({ ...f, tried: [...(f.tried || []), job.want], ...(!job.id && e.made ? { id: e.made } : {}) }));
      if (!live.current) { showToast?.(`${name} isn't fully saved. Open Prep items to finish.`); return false; }
      const some = e.done?.length ? ` Saved so far: ${e.done.join(", ")}.` : "", again = e.stop ? "" : job.form ? " Press Save again to carry on from there." : " Try again.";
      setError(e?.response || e.stop || !e.part ? `${errorText(e)}${some}${e.done?.length ? again : ""}` : `No answer came back while saving ${e.part}.${some}${again}`);
      return false;
    } finally { if (live.current) setBusy(""); }
  }
  const head = <div ref={top} className="scroll-mt-32 flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Prep items</h1><p className="text-base text-jm-ink-2">What gets made here: how much to keep, how big a batch is, and what it goes in.</p></div>
    {!open && <div className="flex gap-2"><button type="button" className={alt} disabled={!!busy} onClick={refresh}>Refresh</button>{data && <button type="button" className={go} disabled={!!busy} onClick={() => { setSaid(""); setError(""); setEdit({ id: null, was: null, key: crypto.randomUUID(), form: BLANK("lb") }); }}>Add a prep item</button>}</div>}</div>;
  const words = <>{error && <p role="alert" className={bad}>{error}</p>}{said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}{busy && <p role="status" className="text-base font-semibold text-jm-ink-strong">{busy}</p>}</>;
  if (!data) return <div className="space-y-4" data-testid="prep-items-page">{head}{error ? <><p role="alert" className={bad}>{error}</p><button type="button" className={alt} onClick={refresh}>Try again</button></> : <p role="status">Loading the prep items…</p>}</div>;
  const items = prepItems(data), mode = data.bulk_par_mode || "window";
  if (open) {
    // What's on screen is measured from the item as it was opened, so a half-finished save and someone else's change
    // don't move things under a person's hands. A new item stays a new one here until all of it is saved.
    const item = edit ? edit.was : itemOf(data, open), current = item && itemOf(data, item.id);
    if (!edit && !item) return <div className="space-y-4" data-testid="prep-items-page">{head}<p className={note}>This item isn't on the list any more.</p><button type="button" className={alt} onClick={close}>Back to the list</button></div>;
    const form = edit ? edit.form : formOf(item), change = next => { const f = typeof next === "function" ? next(form) : { ...form, ...next }; setLeaving(false); setSaid(""); setEdit(edit ? { ...edit, form: f, key: !edit.id && (f.name !== edit.form.name || f.base !== edit.form.base) ? crypto.randomUUID() : edit.key } : { id: item.id, was: item, key: null, form: f }); };
    const { want, problem } = wantOf(item, form, mode, edit?.tried, items.filter(i => i.id !== (edit ? edit.id : item.id)).map(i => i.name)), dirty = !!edit && (!!problem || !!Object.keys(want).length || !item);
    const moved = edit && item && current && want ? clashes(item, current, want, edit.tried) : [];
    return <div className="space-y-4" data-testid="prep-items-page">{head}
      <button type="button" className={alt} disabled={!!busy} onClick={() => dirty ? setLeaving(true) : close()}>Back to the list</button>
      {leaving && <div role="alert" className={`${note} flex flex-wrap items-center gap-3`}><span>What you changed isn't saved.</span><button type="button" className={alt} onClick={close}>Leave without saving</button><button type="button" className={alt} onClick={() => setLeaving(false)}>Stay here</button></div>}
      <ItemForm rid={rid} data={data} items={items} item={item} form={form} mode={mode} change={change} busy={!!busy} onRight={edit ? null : () => save({ id: item.id, was: null, want: {} }, item.name)} />
      <section className={`${card} p-5 space-y-3`} aria-label="Save">{words}
        {!!moved.length && <p className={note}>Someone else changed {moved.join(" and ")} since you opened this. Go back to the list and open it again to see theirs.</p>}
        {dirty && <label className={label}>Why, if it helps later<input aria-label="Why it changed" className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={500} value={form.note} disabled={!!busy} onChange={e => change({ note: e.target.value })} /></label>}
        <div className="flex flex-wrap items-center gap-3"><button type="button" className={go} disabled={!!busy || !dirty || !!moved.length} onClick={() => problem ? setError(problem) : save({ id: edit.id, was: edit.was, want, tried: edit.tried, newKey: edit.key, form: edit }, form.name.trim())}>{busy ? "Saving…" : "Save"}</button>
          <span className="text-base text-jm-ink-2">{!dirty ? "Nothing changed yet." : "Lists already made keep the numbers they were made with. New lists use these."}</span></div></section></div>;
  }
  const q = find.trim().toLowerCase(), shown = items.filter(i => (!q || i.name.toLowerCase().includes(q)) && (track === "all" || (i.on && i.pars.track === track))), look = items.filter(i => i.on && i.look), off = shown.filter(i => !i.on);
  const row = i => <div key={i.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid={`prep-item-${i.id}`}><div className="min-w-0"><b className="block text-lg text-jm-ink-strong">{i.name}</b><span className="block text-base text-jm-ink">{i.on ? parText(i.pars, mode) : i.recipe ? "Not on a prep list" : "Not finished: no batch size yet"}</span>{i.batch && <span className="block text-base text-jm-ink-2">A batch makes {amountText(i.batch.base, i.base)}</span>}</div>
    <button type="button" className={alt} disabled={!!busy} aria-label={`Open ${i.name}`} onClick={() => go2(i)}>Open</button></div>;
  return <div className="space-y-4" data-testid="prep-items-page">{head}{words}
    {!!look.length && <section className={`${card} p-5 border-2 !border-jm-warn`} aria-label="Needs a look"><h2 className={h2}>Needs a look: {look.length}</h2><p className="text-base text-jm-ink">A list with one of these on it can't be made until someone looks at it. If nothing about it changes, say it's still right.</p>
      {look.map(i => <div key={i.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3"><div className="min-w-0"><b className="block text-lg text-jm-ink-strong">{i.name}</b><span className="block text-base text-jm-warn font-semibold">{lookText(i)}</span><span className="block text-base text-jm-ink-2">{parText(i.pars, mode)}{i.batch ? `. A batch makes ${amountText(i.batch.base, i.base)}` : ""}</span></div>
        <div className="flex gap-2"><button type="button" className={alt} disabled={!!busy} aria-label={`Open ${i.name} to check`} onClick={() => go2(i)}>Open</button><button type="button" className={go} disabled={!!busy || !i.recipe} aria-label={`${i.name} is still right`} onClick={() => save({ id: i.id, was: null, want: {} }, i.name)}>Still right</button></div></div>)}</section>}
    <div className={`${card} p-5 flex flex-wrap gap-3 items-end`}><label className={`${label} grow`}>Find an item<input aria-label="Find an item" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={find} onChange={e => setFind(e.target.value)} /></label>
      <label className={label}>List<select aria-label="Which list" className={`${box} block min-h-[52px] mt-1 font-normal`} value={track} onChange={e => setTrack(e.target.value)}><option value="all">All of them</option>{prepTracks(rid).map(t => <option key={t.id} value={t.id}>{TRACK_NAME[t.id]}</option>)}</select></label></div>
    {prepTracks(rid).map(t => { const mine = shown.filter(i => i.on && i.pars.track === t.id); return mine.length ? <section key={t.id} className={card + " p-5"} aria-label={TRACK_NAME[t.id]}><h2 className={h2}>{TRACK_NAME[t.id]}: {mine.length}</h2>{mine.map(row)}</section> : null; })}
    {!!off.length && <details className={card + " p-5"} open={!!q || undefined}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Not on a prep list: {off.length}</summary>{off.map(row)}</details>}
    {!shown.length && <p className="text-base">{items.length ? "Nothing matches." : "No prep items here yet."}</p>}
  </div>;
}

function ItemForm({ rid, data, items, item, form: f, mode, change, busy, onRight }) {
  const set = patch => change({ ...f, ...patch }), measures = measuresOf(f.base), units = [...new Set([...measures, ...Object.keys(item?.units || {}).filter(u => STANDARD.includes(u) || u === "batch"), ...f.containers.map(c => tidy(c.unit)).filter(Boolean)])], cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const [a, b] = RUN[f.track === "bulk" ? "bulk" : "other"], daily = f.daily || Array(7).fill(""), maker = f.track === "bulk" && storeName[BULK_MADE_AT[rid]], num = `${box} w-32 min-h-[52px] font-normal text-center text-lg`;
  // Pars belong to the unit they were typed in, so another unit starts them empty; going back brings the saved ones back.
  const setUnit = unit => { const p = item?.pars; set(p && p.unit === unit ? { unit, weekday: p.weekday, weekend: p.weekend, fixed: p.fixed ?? "", daily: p.daily } : { unit, weekday: Number(f.weekday) === 0 ? f.weekday : "", weekend: Number(f.weekend) === 0 ? f.weekend : "", fixed: "", daily: f.daily?.some(v => Number(v) !== 0) ? Array(7).fill("") : f.daily }); };
  const row = (i, patch) => set({ containers: f.containers.map((c, n) => n === i ? { ...c, ...patch } : c) }), line = (i, patch) => set({ lines: f.lines.map((l, n) => n === i ? { ...l, ...patch } : l) });
  const amount = (name, value, onChange) => <label key={name} className={label}>{name}<span className="flex items-center gap-2 mt-1"><input aria-label={`Par, ${name}`} inputMode="decimal" className={num} value={value} disabled={busy} onChange={e => onChange(e.target.value)} /><span className="font-normal">{many(value === "" ? 2 : value, f.unit)}</span></span></label>;
  // An ingredient: bought (kept in a known unit) or another prep item that is ready to be used.
  const pick = (i, value) => { const [kind, ...rest] = value.split(":"), code = rest.join(":"); if (!value) return line(i, { kind: "raw", code: "", name: "", unit: "" }); const raw = kind === "raw" && data.rawItems.find(r => r.code === code), made = kind === "prepared" && items.find(x => x.id === code);
    line(i, { kind, code, name: raw ? raw.name : made.name, unit: raw ? raw.base_unit : Object.keys(made.units)[0], evidence: "" }); };
  const lineUnits = l => { const raw = l.kind === "raw" && data.rawItems.find(r => r.code === l.code), made = l.kind === "prepared" && items.find(x => x.id === l.code); return [...new Set([l.unit, ...(raw?.base_unit ? unitsLike(raw.base_unit) : Object.keys(made?.units || {}))])].filter(Boolean); };
  const usable = items.filter(x => x.id !== item?.id && x.recipe && !item?.usedBy.includes(x.name)), bought = data.rawItems.filter(r => r.base_unit).sort((x, y) => x.name.localeCompare(y.name));
  return <>
    <section className={`${card} p-5 space-y-3`} aria-label="Name"><h2 className={h2}>{item ? item.name : "A new prep item"}</h2>
      {item?.on && item.look && <div className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>{lookText(item)} Change what's different and save, or say it's still right.</span>{onRight && <button type="button" className={alt} disabled={busy || !item.recipe} onClick={onRight}>Still right</button>}</div>}
      <label className={label}>Name<input aria-label="Item name" className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={160} value={f.name} disabled={busy} onChange={e => set({ name: e.target.value })} /></label>
      {!item && <label className={label}>Measured by<select aria-label="Measured by" className={`${box} block min-h-[52px] mt-1 font-normal`} value={f.base} disabled={busy} onChange={e => { const base = e.target.value, m = measuresOf(base)[0]; set({ base, unit: m, batch: { ...f.batch, measure: m }, containers: f.containers.map(c => ({ ...c, measure: m })) }); }}><option value="lb">Weight (lb, oz)</option><option value="fl_oz">Volume (qt, gal, fl oz)</option><option value="each">Count (each)</option></select><span className="block font-normal text-jm-ink-2 mt-1">This can't change after it's saved.</span></label>}</section>
    <section className={`${card} p-5 space-y-4`} aria-label="How much to keep"><h2 className={h2}>How much to keep</h2>
      <label className="flex items-center gap-3 text-base font-semibold text-jm-ink-strong min-h-[44px]"><input type="checkbox" className="w-6 h-6" aria-label="On a prep list" checked={f.on} disabled={busy} onChange={e => set({ on: e.target.checked, ...(e.target.checked && !f.unit ? { unit: units[0], weekday: "", weekend: "", fixed: "", daily: f.daily && Array(7).fill("") } : {}) })} />On a prep list</label>
      {f.on && <><div className="grid gap-3 md:grid-cols-3">
        <label className={label}>Which list<select aria-label="Prep list" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={f.track} disabled={busy} onChange={e => set({ track: e.target.value })}>{prepTracks(rid).map(t => <option key={t.id} value={t.id}>{TRACK_NAME[t.id]}</option>)}</select></label>
        <label className={label}>How it's planned<select aria-label="How it's planned" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={f.schedule} disabled={busy} onChange={e => set({ schedule: e.target.value })}>{SCHEDULES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        <label className={label}>Counted in<select aria-label="Par unit" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={f.unit} disabled={busy} onChange={e => setUnit(e.target.value)}>{!f.unit && <option value="">Pick one</option>}{[...new Set([f.unit, ...units])].filter(Boolean).map(u => <option key={u} value={u}>{cap(unitName(u))}</option>)}</select></label></div>
        {showsRuns(f, mode, item) && <div className="flex flex-wrap gap-5">{amount(a, f.weekday, v => set({ weekday: v }))}{amount(b, f.weekend, v => set({ weekend: v }))}</div>}
        {showsDaily(f, mode, item) && <div><p className={label}>Par for each day. A run adds up the days it covers: Tuesday to Thursday, or Friday to Monday.</p><div className="flex flex-wrap gap-4 mt-2">{DAYS.map((d, i) => amount(d, daily[i], v => set({ daily: daily.map((x, n) => n === i ? v : x) })))}</div></div>}
        {f.schedule === "recurring" && <><div className="flex flex-wrap gap-2" role="group" aria-label="Days it's made">{DAYS.map((d, i) => <button type="button" key={d} aria-pressed={f.days.includes(i)} className={`${alt} ${f.days.includes(i) ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} disabled={busy} onClick={() => set({ days: f.days.includes(i) ? f.days.filter(x => x !== i) : [...f.days, i] })}>{d}</button>)}</div>{amount("each of those days", f.fixed, v => set({ fixed: v }))}</>}</>}</section>
    <section className={`${card} p-5 space-y-3`} aria-label="Batch size"><h2 className={h2}>One batch makes</h2>
      <div className="flex flex-wrap items-center gap-2"><input aria-label="One batch makes" inputMode="decimal" className={num} value={f.batch.quantity} disabled={busy} onChange={e => set({ batch: { ...f.batch, quantity: e.target.value } })} /><select aria-label="Batch measure" className={`${box} min-h-[52px]`} value={f.batch.measure} disabled={busy} onChange={e => set({ batch: { ...f.batch, measure: e.target.value } })}>{measures.map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select></div>
      {maker && <p className="text-base text-jm-ink-2">{maker} makes this one for this store and goes by the size here. If the batch changes, change it at {maker} too.</p>}</section>
    <section className={`${card} p-5 space-y-3`} aria-label="Containers"><h2 className={h2}>Containers</h2><p className="text-base text-jm-ink-2">What it's counted and stored in, and how much each holds full.</p>
      {f.containers.map((c, i) => <div key={i} className="border-t border-jm-line pt-3 flex flex-wrap items-center gap-2" data-testid="container">{c.was ? <b className="text-lg text-jm-ink-strong min-w-[140px]">{cap(c.unit)}</b> : <input aria-label={`Container ${i + 1} name`} placeholder="Half pan" className={`${box} w-48 min-h-[52px]`} maxLength={80} value={c.unit} disabled={busy} onChange={e => { const old = tidy(c.unit), now = tidy(e.target.value); set({ containers: f.containers.map((x, n) => n === i ? { ...x, unit: e.target.value } : x), ...(old && f.unit === old ? { unit: now } : {}) }); }} />}
        <span className="text-base">holds</span><input aria-label={`How much a ${c.unit || "container"} holds`} inputMode="decimal" className={num} value={c.quantity} disabled={busy} onChange={e => row(i, { quantity: e.target.value })} /><select aria-label={`Measure for ${c.unit || "container"}`} className={`${box} min-h-[52px]`} value={c.measure} disabled={busy} onChange={e => row(i, { measure: e.target.value })}>{measures.map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select>
        {!c.was && <button type="button" className={alt} disabled={busy} aria-label={`Take off container ${i + 1}`} onClick={() => set({ containers: f.containers.filter((x, n) => n !== i), ...(f.unit === tidy(c.unit) ? { unit: measures[0] } : {}) })}>Take off</button>}</div>)}
      <button type="button" className={alt} disabled={busy} onClick={() => set({ containers: [...f.containers, { unit: "", quantity: "", measure: measures[0], was: null }] })}>Add a container</button></section>
    <section className={`${card} p-5 space-y-3`} aria-label="What goes in a batch"><h2 className={h2}>What goes in a batch</h2>
      {f.lines.map((l, i) => <div key={i} className="border-t border-jm-line pt-3 flex flex-wrap items-center gap-2" data-testid="ingredient"><select aria-label={`Ingredient ${i + 1}`} className={`${box} min-h-[52px] grow max-w-full`} value={l.code ? `${l.kind}:${l.code}` : ""} disabled={busy} onChange={e => pick(i, e.target.value)}><option value="">Pick one</option>{l.code && !(l.kind === "raw" ? bought.some(r => r.code === l.code) : usable.some(x => x.id === l.code)) && <option value={`${l.kind}:${l.code}`}>{l.name}</option>}<optgroup label="Bought">{bought.map(r => <option key={r.code} value={`raw:${r.code}`}>{r.name}</option>)}</optgroup><optgroup label="Made here">{usable.map(x => <option key={x.id} value={`prepared:${x.id}`}>{x.name}</option>)}</optgroup></select>
        <input aria-label={`Amount of ingredient ${i + 1}`} inputMode="decimal" className={num} value={l.quantity} disabled={busy} onChange={e => line(i, { quantity: e.target.value })} /><select aria-label={`Measure for ingredient ${i + 1}`} className={`${box} min-h-[52px]`} value={l.unit} disabled={busy || !l.code} onChange={e => line(i, { unit: e.target.value })}>{lineUnits(l).map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select>
        <button type="button" className={alt} disabled={busy} aria-label={`Take off ingredient ${i + 1}`} onClick={() => set({ lines: f.lines.filter((x, n) => n !== i) })}>Take off</button></div>)}
      <button type="button" className={alt} disabled={busy} onClick={() => set({ lines: [...f.lines, { kind: "raw", code: "", name: "", quantity: "", unit: "", evidence: "" }] })}>Add an ingredient</button>
      <p className="text-base text-jm-ink-2">Something bought isn't here? Set how it's counted first, under Items and pars.</p></section>
    {!!item?.usedBy.length && <p className="text-base text-jm-ink-2">Also goes into {item.usedBy.join(", ")}. If the batch size, a container or the name changes, those need a look after.</p>}
  </>;
}
