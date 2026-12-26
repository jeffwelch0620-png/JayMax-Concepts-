import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { draftOwner } from "../lib/countDraft";
import { areasOf, boxOf, boxesOf, carry, clean, countBody, doneIn, keptCount, lockedIds, moneyTotal, okQuantity, okValue, otherUnit, progress, recounted, replacedIds, startCount, totalOf, unitReady, unitsFor, countedElsewhere } from "../lib/itemCount";
import { short } from "../lib/prepList";
import { errorText, useSave } from "../lib/useSave";
import { CountLayoutForm, ScopeForm } from "./ActualInventoryTab";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { StaffCountReview } from "./StaffCountReview";
import { StoreTransfers } from "./StoreTransfers";

// The item count (Jeff 2026-12-22, step 3 of the new screens): "purchased items, one storage area at a time." Walk the
// areas, then put a value on what was counted. It reads and saves what the old Enter Counts page does
// (ActualInventoryTab.js), and a count can be saved without values and finished later.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const TIMING = { before_receipts: "before that day's deliveries", after_receipts: "after that day's deliveries" };
export const SOURCES = ["Last invoice prices", "Price on the case", "Supplier price list"];

export function ItemCountPage({ rid, drafts }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [counting, setCounting] = useState(null), [list, setList] = useState(null), [busy, setBusy] = useState(false), [said, setSaid] = useState(null), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    let on = true; setError("");
    // A save whose answer was lost but that did land is on the record now: what was typed for it is done with, unless it
    // was changed after.
    const landed = counts => { let found = null; for (const k of drafts ? [...drafts.keys()] : []) { const a = drafts.get(k), c = String(k).startsWith(`save:item-count:${rid}:count:`) && counts.find(x => x.request_key === a?.key); if (!c) continue;
      const mine = keptCount({ rid, owner: draftOwner(false), recountId: String(k).split(":count:")[1] }); if (JSON.stringify(mine.read()) === a.typed) mine.clear(); drafts.delete(k); found = c; } return found; };
    // What staff sent in is its own read: a problem with it is said on its card and never hides the counts.
    Promise.all([api.actualSetup(rid), api.actualCounts(rid), api.actualClosed(rid), api.actualHandoffs(rid), api.staffCountSheets(rid).then(r => r.filter(x => x.latest && !x.decision).length).catch(() => null)])
      .then(([setup, counts, closed, handoffs, sheets]) => { if (!on) return; const c = landed(counts); if (c) setSaid(`The count for ${dayText(c.count_date)} did save.`); setData({ setup, counts, closed, handoffs, sheets }); }).catch(e => on && setError(errorText(e)));
    return () => { on = false; };
  }, [rid, epoch, drafts]);
  const refresh = () => setEpoch(n => n + 1), head = <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Item count</h1><p className="text-base text-jm-ink-2">What you buy, counted one storage area at a time.</p></div>{!counting && <button type="button" className={alt} onClick={() => { setSaid(null); refresh(); }}>Refresh</button>}</div>;
  if (!data) return <div className="space-y-4" data-testid="item-count-page">{head}{error ? <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>Couldn't read the counts: {error}</span><button type="button" className={alt} onClick={refresh}>Try again</button></div> : <p role="status">Loading the counts…</p>}</div>;
  const { setup, counts, closed, handoffs, sheets } = data, scope = list || setup.scope, replaced = replacedIds(counts), locked = lockedIds(closed, handoffs), by = api.currentSession?.()?.user?.name || "the signed-in manager";
  const typedFor = id => keptCount({ rid, owner: draftOwner(false), recountId: id });
  // Counted again: the old numbers, on the list and walk order they were counted with. typed: numbers from a new count
  // that was started for the same day; they go on top.
  async function again(id, typed = null) {
    setBusy(true); setError(""); setSaid(null);
    try { const c = await api.actualCount(rid, id); if (c?.header?.id !== id) throw new Error("That answer was for another count."); if (live.current) { if (typed) typedFor("new").clear(); setCounting({ scope: c.scope, layout: c.layout || null, recount: c, typed }); } }
    catch (e) { if (live.current) setError(errorText(e)); } finally { if (live.current) setBusy(false); }
  }
  async function pickList(id) {
    if (id === setup.scope.header.id) { setList(null); return; }
    setBusy(true); setError("");
    try { const s = await api.actualScopeDetails(rid, id); if (live.current) setList(s); } catch (e) { if (live.current) setError(errorText(e)); } finally { if (live.current) setBusy(false); }
  }
  if (counting) return <div className="space-y-4" data-testid="item-count-page">{head}{error && <p role="alert" className={bad}>{error}</p>}
    <CountWalk key={`${counting.scope.header.id}:${counting.recount?.header.id || "new"}`} rid={rid} {...counting} items={setup.items} profiles={setup.unitProfiles || []} counts={counts} locked={locked} busy={busy} by={by} drafts={drafts} onAgain={again} onClose={() => { setCounting(null); setError(""); refresh(); }}
      onSaved={r => { setCounting(null); setSaid(r.header.status === "complete" ? `The count for ${dayText(r.header.count_date)} is saved. The food cost report can use it.` : `The count for ${dayText(r.header.count_date)} is saved, not finished. Finish it below before the food cost report can use it.`); refresh(); }} /></div>;
  const started = scope && typedFor("new").read(), versions = new Set(counts.map(c => c.scope_id)).size > 1, waiting = closed.filter(p => p.period_status === "reopened").length;
  return <div className="space-y-4" data-testid="item-count-page">{head}
    {said && <p role="status" className="rounded-xl bg-jm-ok-soft text-jm-ok font-semibold p-3 text-base">{said}</p>}{error && <p role="alert" className={bad}>{error}</p>}
    {waiting > 0 && <p role="alert" className={note}>{waiting === 1 ? "A food cost period was" : `${waiting} food cost periods were`} reopened and {waiting === 1 ? "needs" : "need"} to be closed again. An owner does that under Reports, Food cost from counts.</p>}
    {!scope ? <p className={note}>Pick what gets counted first, under Set up the count.</p> : <section className={card + " p-5 space-y-3"} aria-label="Count now"><h2 className={h2}>{started ? "You have a count started" : "Count now"}</h2>
      <p className="text-base">{started && started.date !== todayISO() ? `Started for ${started.date ? dayText(started.date) : "a day not picked yet"}. ` : ""}{scope.items.length} items{list ? `, on the older list from version ${scope.header.revision}` : ""}. Leave out anything prepped: the nightly count has that.</p>
      <button type="button" className={go} disabled={busy} onClick={() => { setSaid(null); setCounting({ scope, layout: setup.layout, recount: null }); }}>{started ? "Keep counting" : "Start the count"}</button></section>}
    <section className={card + " p-5"} aria-label="Counts so far"><h2 className={h2}>Counts so far</h2>{!counts.length && <p className="text-base mt-2">None yet.</p>}
      {counts.map(c => { const old = replaced.has(c.id), shut = !old && locked.has(c.id), full = c.status === "complete"; return <div key={c.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid="count-row"><span className="text-base"><b className="block text-lg text-jm-ink-strong">{dayText(c.count_date)}</b>{c.timing === "after_receipts" ? "After that day's deliveries. " : ""}{versions ? `List version ${c.scope_revision}. ` : ""}
        <b className={old || shut ? "text-jm-ink-2" : full ? "text-jm-ok" : "text-jm-warn"}>{old ? "Replaced by a newer count" : shut ? "Locked: a closed food cost period uses it" : full ? "Finished" : "Not finished"}</b></span>
        {!old && !shut && <button type="button" className={alt} aria-label={`${full ? "Count again" : "Finish"} ${dayText(c.count_date)}`} disabled={busy} onClick={() => again(c.id)}>{typedFor(c.id).read() ? "Keep counting" : full ? "Count it again" : "Finish it"}</button>}</div>; })}</section>
    <Fold title={`Count sheets for staff${sheets ? `: ${sheets} to look at` : sheets === null ? ": couldn't be read" : ""}`} start={sheets > 0}><StaffCountReview key={rid} restaurantId={rid} scope={setup.scope} onAccepted={refresh} /></Fold>
    <Fold title="Set up the count" start={!setup.scope}>
      {setup.scope && (setup.scopes || []).length > 1 && <label className="block text-base font-semibold text-jm-ink">List to count<select aria-label="List to count" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} disabled={busy} value={scope.header.id} onChange={e => pickList(e.target.value)}>{setup.scopes.map(s => <option key={s.id} value={s.id}>Version {s.revision}{s.id === setup.scope.header.id ? ", in use now" : ""}: {s.note}</option>)}</select></label>}
      {setup.scope && setup.proposedLayout && <Fold inner title={setup.layout ? "Storage areas, in walking order" : "Set the storage areas, in walking order"}><CountLayoutForm key={`${setup.scope.header.id}:${setup.layout?.header.id || "new"}`} scope={setup.scope} layout={setup.layout} proposal={setup.proposedLayout} onSave={async (body, key) => {
        const saved = await api.actualSaveLayout(rid, body, key); if (!saved?.header?.id) throw new Error("The walk order wasn't confirmed. Try again."); if (live.current) refresh(); return saved; }} /></Fold>}
      <Fold inner title="Which items get counted" start={!setup.scope}><ScopeForm key={setup.scope?.header.id || "first"} setup={setup} onSave={async (body, key) => { const s = await api.actualScope(rid, body, key); if (!s?.header?.id) throw new Error("The list wasn't confirmed. Try again."); if (live.current) { setList(null); refresh(); } }} /></Fold></Fold>
    <Fold title="Move items between stores"><StoreTransfers key={rid} rid={rid} /></Fold>
  </div>;
}

// A part of the page that isn't read or shown until it's opened.
function Fold({ title, start = false, inner = false, children }) {
  const [open, setOpen] = useState(start);
  return <section className={inner ? "border-t border-jm-line mt-3 pt-3" : `${card} p-5`}><button type="button" className="w-full min-h-[44px] text-left text-lg font-bold text-jm-ink-strong" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} {title}</button>{open && <div className="jm-big mt-3 space-y-3">{children}</div>}</section>;
}

function CountWalk({ rid, scope, layout, recount, typed = null, items, profiles, counts, locked, busy, by, drafts, onAgain, onClose, onSaved }) {
  const [walk] = useState(() => areasOf(scope, layout, items)), [kept] = useState(() => keptCount({ rid, owner: draftOwner(false), recountId: recount?.header.id }));
  const [first] = useState(() => { const fresh = startCount({ scope, walk, profiles, recount, today: todayISO() }), own = kept.read(), was = typed || own; if (!was) return { fresh, count: fresh, lost: [] };
    // The saved count, then what was already typed to finish it, then the numbers from the new count.
    const mine = own ? carry(own, fresh, scope, walk) : { count: fresh, lost: [] }, more = typed && carry(typed, mine.count, scope, walk, false), c = more ? { count: more.count, lost: [...new Set([...mine.lost, ...more.lost])] } : mine, count = recount ? c.count : { ...c.count, date: was.date, timing: was.timing }; if (typed) kept.write(count); return { was: true, fresh, count, lost: c.lost }; });
  const [count, setCount] = useState(first.count), [at, setAt] = useState(0), [checked, setChecked] = useState(false), [asking, setAsking] = useState(false), [cleared, setCleared] = useState(0), [switched, setSwitched] = useState({}), save = useSave(`item-count:${rid}`, drafts), top = useRef(null), id = `count:${recount?.header.id || "new"}`;
  const set = change => { setChecked(false); save.clear(); setCount(c => { const next = { ...c, ...change(c) }; kept.write(next); return next; }); };
  function startOver() { kept.clear(); save.forget(id); save.clear(); setCount(first.fresh); setChecked(false); setAsking(false); setSwitched({}); setCleared(n => n + 1); setAt(0); }
  const go2 = n => { setAt(n); setSwitched({}); top.current?.scrollIntoView?.({ block: "start" }); };
  const named = Object.fromEntries(scope.items.map(i => [i.item_code, i])), last = walk.areas.length, p = progress(scope, walk, count), area = walk.areas[at];
  const same = !recount && counts.find(c => c.scope_id === scope.header.id && c.count_date === count.date && c.timing === count.timing && !replacedIds(counts).has(c.id));
  const sized = scope.items.filter(i => totalOf(walk, count, i.item_code) != null && !unitReady(count.units[i.item_code])), finished = p.counted === p.total && p.valued === p.total, dated = !!count.date && count.date <= todayISO();
  async function send() {
    const body = countBody({ scope, walk, count, by, checked: finished && checked, recount }); let sent;
    const r = await save.run(id, async () => ({ body, typed: JSON.stringify(kept.read()) }), a => { sent = a.typed; return api.actualSaveCount(rid, a.body, a.key); }, x => !!x?.header?.id && x.header.scope_id === scope.header.id && x.lines?.length === scope.items.length, JSON.stringify(body));
    // Numbers typed since, in a copy of this page opened while it was on its way, stay.
    if (r && JSON.stringify(kept.read()) === sent) kept.clear(); if (r && save.isLive()) onSaved(r);
  }
  const amount = i => { const t = totalOf(walk, count, i.item_code), u = count.units[i.item_code]; return t == null ? "Not counted" : `${short(t)} ${u.unit}${unitReady(u) && u.unit !== i.base_unit ? ` × ${short(u.per)} = ${short(Number(t) * Number(u.per))} ${i.base_unit}` : ""}`; };
  return <fieldset disabled={!!save.busy || busy} className="min-w-0 space-y-4" aria-label={recount ? "Count again" : "New count"}>
    <section ref={top} className={card + " p-5 space-y-3"}><div className="flex flex-wrap justify-between items-center gap-3"><h2 className={h2}>{recount ? `${dayText(count.date)}, counted again` : "New count"}</h2><span className="flex flex-wrap gap-2"><button type="button" className={alt} aria-expanded={asking} onClick={() => setAsking(!asking)}>Start over</button><button type="button" className={alt} onClick={onClose}>Stop for now</button></span></div>
      {asking && <div className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>{recount ? "This puts back the numbers that were saved." : "This clears every number you typed."}</span><button type="button" className={alt} onClick={startOver}>Yes, start over</button></div>}
      {first.was && !cleared && <p role="status" className="rounded-xl bg-jm-accent-soft text-jm-ink-strong p-3 text-base">What you typed earlier is still here.</p>}
      {!!first.lost.length && !cleared && <p role="alert" className={note}>The storage areas changed since you started. Count these again: {first.lost.map(c => named[c].name_snapshot).join(", ")}.</p>}
      {recount?.header.note && <p className="text-base text-jm-ink-2">Its note: {recount.header.note}</p>}
      {recount ? <p className="text-base">Same day{count.timing === "after_receipts" ? `, ${TIMING.after_receipts}` : ""}. The old count stays in the history.</p> : <div className="flex flex-wrap items-end gap-3"><label className="text-base font-semibold text-jm-ink">Counted on<input type="date" aria-label="Counted on" max={todayISO()} className={`${box} block min-h-[52px] mt-1 font-normal`} value={count.date} onChange={e => { const v = e.target.value; set(() => ({ date: v })); }} /></label>
        <label className="text-base font-semibold text-jm-ink">Was there a delivery that day?<select aria-label="Was there a delivery that day?" className={`${box} block min-h-[52px] mt-1 font-normal`} value={count.timing} onChange={e => { const v = e.target.value; set(() => ({ timing: v })); }}><option value="before_receipts">No, or counted before it came</option><option value="after_receipts">Yes, counted after it was put away</option></select></label></div>}
      {!dated && <p role="alert" className={note}>Pick the day it was counted. It can't be a day that hasn't come yet.</p>}
      {same && <div role="alert" className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>{dayText(same.count_date)} already has a count{locked.has(same.id) ? ", and a closed food cost period uses it, so it can't be counted again. Pick another day" : ". Pick another day, or put your numbers on that count"}.</span>{!locked.has(same.id) && <button type="button" className={alt} onClick={() => onAgain(same.id, first.was || p.counted || Object.values(count.qty).some(v => v !== "") ? count : null)}>Open that count</button>}</div>}</section>
    <nav className="grid gap-2 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Storage areas">{walk.areas.map((a, n) => <button type="button" key={a.name} aria-current={at === n} className={`min-h-[60px] rounded-xl px-3 py-2 text-left border-2 ${at === n ? "border-jm-accent bg-jm-accent-soft" : "border-jm-line bg-jm-surface"}`} onClick={() => go2(n)}><b className="block text-base leading-tight text-jm-ink-strong">{a.name}</b><small className="text-sm text-jm-ink-2">{doneIn(a, count)} of {a.items.length}</small></button>)}
      <button type="button" aria-current={at === last} className={`min-h-[60px] rounded-xl px-3 py-2 text-left border-2 ${at === last ? "border-jm-accent bg-jm-accent-soft" : "border-jm-line bg-jm-surface"}`} onClick={() => go2(last)}><b className="block text-base leading-tight text-jm-ink-strong">Values and save</b><small className="text-sm text-jm-ink-2">{p.valued} of {p.total}</small></button></nav>
    {area ? <section className={card + " p-5"} aria-label={area.name}><h2 className={h2}>{at + 1}. {area.name}</h2><p className="text-base text-jm-ink-2">Count what's here. Leave it blank if you didn't count it; 0 means there is none.</p>
      {area.items.map(code => { const i = named[code], key = boxOf(code, area.code), u = count.units[code], more = boxesOf(walk, code).length > 1; return <div key={code} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid={`area-item-${code}`}><span className="text-base min-w-[160px] flex-1"><b className="block text-lg text-jm-ink-strong">{i.name_snapshot}</b>{more ? `Also kept in ${walk.areas.filter(a => a !== area && a.items.includes(code)).map(a => a.name).join(", ")}. Total: ${totalOf(walk, count, code) == null ? "not finished" : `${short(totalOf(walk, count, code))} ${u.unit}`}` : !walk.layoutId && i.location_notes}</span>
        <span className="flex flex-wrap items-center gap-2"><input aria-label={`${i.name_snapshot} in ${area.name}`} inputMode="decimal" className={`${box} w-[110px] h-[56px] text-center !text-2xl font-bold`} value={count.qty[key] ?? ""} onChange={e => { const v = e.target.value; if (okQuantity(v)) set(c => recounted(c, code, { qty: { ...c.qty, [key]: v } })); }} />
          <Unit key={cleared} item={i} unit={u} options={unitsFor(i, profiles)} onChange={(v, picked) => { if (!picked) {
            // One size per item: a typed size also measures what was counted elsewhere, so it says so instead of changing it quietly.
            const also = countedElsewhere(count, walk, code, area).map(a => a.name); if (also.length) setSwitched(s => ({ ...s, [code]: { also } }));
            set(c => recounted(c, code, { units: { ...c.units, [code]: v } })); return; } const { change, again } = otherUnit(count, walk, code, area, v); setSwitched(s => { const all = [...new Set([...(s[code]?.again || []), ...again])]; return all.length ? { ...s, [code]: { unit: v.unit, again: all } } : s; }); set(() => change); }} /></span>
          {switched[code]?.also && <p role="alert" className={`${note} w-full`}>This size is used for {i.name_snapshot} in {switched[code].also.join(" and ")} too. If it's a different size there, change that number to match.</p>}
          {switched[code]?.again && <p role="alert" className={`${note} w-full`}>{i.name_snapshot} is counted in {switched[code].unit || "another size"} now, so its number in {switched[code].again.join(" and ")} was cleared. Count it there again.</p>}</div>; })}
      <button type="button" className={`${go} w-full mt-4`} onClick={() => go2(at + 1)}>{at + 1 < last ? `Next: ${walk.areas[at + 1].name}` : "Next: values"}</button></section>
      : <section className={card + " p-5 space-y-3"} aria-label="Values and save"><h2 className={h2}>What it's worth</h2>
        <p className="text-base text-jm-ink-2">{p.counted} counted + {p.open.length} not counted = {p.total} items. Values so far: {moneyTotal(scope, walk, count)}.</p>
        {!!p.open.length && <div className={note}>Not counted: {p.open.slice(0, 12).map(i => i.name_snapshot).join(", ")}{p.open.length > 12 ? ` and ${p.open.length - 12} more` : ""}. <button type="button" className={`${alt} mt-2 block`} onClick={() => go2(walk.areas.findIndex(a => a.items.some(c => clean(count.qty[boxOf(c, a.code)]) == null)))}>Go to the first one</button></div>}
        {!!p.priced.length && <><div role="group" aria-label="Where the values come from" className="space-y-2"><b className="block text-base text-jm-ink">Where do the values come from?</b><div className="flex flex-wrap gap-2">{SOURCES.map(s => <button type="button" key={s} aria-pressed={count.source === s} className={`${alt} ${count.source === s ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => set(() => ({ source: s }))}>{s}</button>)}</div>
            <input aria-label="Somewhere else the values come from" placeholder="Or type where" maxLength={300} className={`${box} w-full min-h-[52px]`} value={SOURCES.includes(count.source) ? "" : count.source} onChange={e => { const v = e.target.value; set(() => ({ source: v })); }} /></div>
          <p className="text-base text-jm-ink-2">The whole value of what's there, without tax or fees.</p>
          {p.priced.map(i => <label key={i.item_code} className="border-t border-jm-line pt-3 flex flex-wrap justify-between items-center gap-3 text-base"><span><b className="block text-lg text-jm-ink-strong">{i.name_snapshot}</b>{amount(i)}</span><span className="flex items-center gap-2 text-xl font-bold">$<input aria-label={`Value of ${i.name_snapshot}`} inputMode="decimal" className={`${box} w-[130px] h-[56px] text-right !text-xl font-bold`} value={count.values[i.item_code] ?? ""} onChange={e => { const v = e.target.value; if (okValue(v)) set(c => ({ ...recounted(c, i.item_code, {}), values: { ...c.values, [i.item_code]: v } })); }} /></span></label>)}</>}
        <label className="block text-base font-semibold text-jm-ink">Note (optional)<input aria-label="Note on this count" maxLength={1000} className={`${box} block w-full min-h-[52px] mt-1 font-normal`} value={count.note} onChange={e => { const v = e.target.value; set(() => ({ note: v })); }} /></label>
        {!!sized.length && <p role="alert" className={note}>Say how big one is for {sized.map(i => i.name_snapshot).join(", ")}.</p>}
        {finished && <label className="flex items-center gap-3 text-base font-semibold text-jm-ink-strong min-h-[52px]"><input type="checkbox" className="w-7 h-7" checked={checked} onChange={e => setChecked(e.target.checked)} />I checked every amount, size and value.</label>}
        {!finished && <p className={note}>{p.counted ? "You can save it like this and finish it later. The food cost report can't use it until every item has a number and a value." : "Count at least one item before you save."}</p>}
        {save.error?.id === id && <p role="alert" className={bad}>{save.error.text}</p>}
        <button type="button" className={`${go} w-full`} disabled={!!save.busy || !p.counted || !!sized.length || !dated || !!same || (finished && (!checked || (p.unsourced && !count.source.trim())))} onClick={send}>{save.busy ? "Saving…" : save.waiting(id) ? "Save it again" : finished ? "Save the count" : "Save it, not finished"}</button>
        {finished && checked && p.unsourced && !count.source.trim() && <p className={note}>Say where the values come from first.</p>}</section>}
  </fieldset>;
}

// What one is: a reviewed count unit, the item's own unit, or a size typed for this count.
function Unit({ item, unit, options, onChange }) {
  const known = options.findIndex(o => o.unit === unit.unit && Number(o.per) === Number(unit.per)), [other, setOther] = useState(known < 0);
  return <span className="flex flex-wrap items-center gap-2"><select aria-label={`What ${item.name_snapshot} is counted in`} className={`${box} min-h-[56px]`} value={other ? "other" : String(known)} onChange={e => { const v = e.target.value; setOther(v === "other"); onChange(v === "other" ? { unit: "", per: "" } : options[Number(v)], true); }}>
    {options.map((o, n) => <option key={o.unit + o.per} value={n}>{o.unit}{o.unit === item.base_unit ? "" : ` (${short(o.per)} ${item.base_unit})`}</option>)}<option value="other">Another size</option></select>
    {other && <><input aria-label={`Name of the ${item.name_snapshot} container`} placeholder="case" maxLength={40} className={`${box} w-[110px] min-h-[56px]`} value={unit.unit} onChange={e => onChange({ ...unit, unit: e.target.value })} /><label className="flex items-center gap-2 text-base">holds<input aria-label={`${item.base_unit} in one ${item.name_snapshot} container`} inputMode="decimal" className={`${box} w-[90px] min-h-[56px]`} value={unit.per} onChange={e => okQuantity(e.target.value) && onChange({ ...unit, per: e.target.value })} />{item.base_unit}</label></>}</span>;
}
