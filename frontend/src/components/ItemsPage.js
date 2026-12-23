import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { DEFAULT_STORAGE_AREAS, PURCHASE_UNITS, VENDORS } from "../lib/calc";
import { parDecimal } from "../lib/inventoryPars";
import { COUNT_UNITS, FIELDS, known, MISSING, missing, countReady, PACK, PACK_UNITS, packReady, packSize, parOf, readItemSetup, sameKind, saveItem, SIZE_UNITS, SKU_FIELDS, toBase } from "../lib/itemSetup";
import { amountText, isMoreThanZero, many, measured, same, unitName } from "../lib/prepSetup";
import { useEdit } from "../lib/useEdit";
import { errorText } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { SharedCatalogLink } from "./SharedCatalogLink";

// Items and pars (Jeff 2026-12-22, step 4 of the new screens): "Search first, then one page per item with sizes, pars and
// areas." It was 176 buttons on one page. lib/itemSetup.js saves the records behind an item in order. Only an owner
// changes one; a General Manager looks.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", label = "text-base font-semibold text-jm-ink-strong", num = `${box} w-32 min-h-[52px] font-normal text-center text-lg`;
const text = v => v == null ? "" : String(v), cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s, n3 = v => Number(Number(v).toFixed(3));
const skuForm = v => Object.fromEntries(SKU_FIELDS.map(k => [k, k === "available" ? v.available !== false : k === "preferred" ? !!v.preferred : k === "unitUOM" ? known(text(v.unitUOM)) : text(v[k])]));
const newSku = first => ({ vendor: VENDORS[0], vendorSku: "", purchaseUnit: "case", packCount: "", unitQty: "", unitUOM: "lb", price: "", available: true, preferred: first });
const measureOnly = unit => ["lb", "oz", "gal", "qt", "fl_oz", "g", "kg"].includes(known(unit));   // counted by weight or volume itself, so one holds one
// A size or a par set for another counted unit isn't this one's: 4 cases aren't 4 bags. It is said, and typed again.
const unitOf = f => f.countUnit.trim().toLowerCase().replace(/\s+/g, " ");
const forUnit = (item, set) => !!set && known(text(set.unit).toLowerCase()) === known(unitOf({ countUnit: item.countUnit || "" }));
export function formOf(item, s) {
  const c = forUnit(item, s?.profiles.count) ? s.profiles.count : null, m = c && measured(c.size, c.base), base = s?.native || known(item.baseUnit);
  return { name: item.name, storageArea: item.storageArea || "", countActive: !!item.countActive, orderEnabled: !!item.orderEnabled, salesTracked: !!item.salesTracked, active: !!item.active, countUnit: item.countUnit || "", size: m ? m.quantity : "", measure: m ? m.unit : SIZE_UNITS.includes(base) ? base : "lb", par: forUnit(item, parOf(s)) ? parOf(s).quantity : "", skus: Object.fromEntries(item.vendorSkus.map(v => [v.id, skuForm(v)])), added: [], right: {} };
}
const BLANK = area => ({ name: "", storageArea: area, countActive: true, orderEnabled: true, salesTracked: false, active: true, countUnit: "case", size: "", measure: "lb", par: "", skus: {}, added: [newSku(true)], right: {} });
const packTouched = (x, old) => PACK.some(k => x[k].trim() !== old[k]);

// What Save would send: what differs from the item as it was opened, and what was said to be right as it stands (f.right).
// others: every other item here, for a supplier's number that is taken.
export function wantOf(item, s, f, others = []) {
  const say = problem => ({ problem }), want = {}, fields = {}, was = item && formOf(item, s), money = v => /^\d+(\.\d{1,4})?$/.test(v), unit = unitOf(f);
  if (!f.name.trim()) return say("Type a name."); if (!unit) return say("Say what it's counted by, like case or bag.");
  for (const k of FIELDS) if (!item || f[k] !== was[k]) fields[k] = k === "countUnit" ? unit : typeof f[k] === "string" ? f[k].trim() : f[k];
  if (Object.keys(fields).length) want.fields = fields;
  const plainUnit = measureOnly(unit), size = plainUnit ? "1" : f.size.trim(), measure = plainUnit ? known(unit) : f.measure, had = s?.profiles.count, ready = !!had && !had.stale;
  const newUnit = !!item && f.countUnit !== was.countUnit, touched = newUnit || (item && (f.size !== was.size || f.measure !== was.measure)), par = f.par.trim(), old = parOf(s), parMoves = f.par !== (was?.par ?? "");
  // A size is saved when it was typed or said to be right, or when a par has to stand on it; never because the page was open.
  if (!item || touched || f.right.count || (par !== "" && !ready && parMoves && size)) {
    if (size === "" && item && was.size === "" && !newUnit) { /* cleared again: still not set */ }
    else if (!isMoreThanZero(size)) return say(unit === "each" ? "Type how much one holds." : `Type how much one ${unit} holds.`);
    else want.count = { size, measure };
  }
  const skus = {}, added = [], packs = [];
  for (const v of item?.vendorSkus || []) {
    const x = f.skus[v.id] || skuForm(v), old = was.skus[v.id], diff = {}, moved = packTouched(x, old);
    for (const k of SKU_FIELDS) if (x[k] !== old[k]) diff[k] = typeof x[k] === "string" ? x[k].trim() : x[k];
    if (moved) { delete diff.price; if (!isMoreThanZero(x.packCount) || !isMoreThanZero(x.unitQty) || !x.unitUOM) return say(`Fill in ${v.vendor}'s whole pack: how many, how big, and the measure.`); }
    if ("price" in diff) { if (diff.price === "") diff.price = null; else if (!money(diff.price)) return say(`Type ${v.vendor}'s price as a number, like 42.50.`); }
    if (Object.keys(diff).length) skus[v.id] = diff; if (f.right[v.id] && !moved) { const p = s?.profiles[v.id]; packs.push({ id: v.id, ...(f.right[v.id] === "kept" ? { size: p.size, unit: p.base } : { size: packSize(v), unit: v.unitUOM }) }); }
  }
  for (const a of f.added) {
    if (!a.vendorSku.trim() && a.packCount === "" && a.unitQty === "" && a.price === "") { if (item || f.added.length > 1) return say("Fill in the new supplier line, or take it off."); continue; }
    if (!a.vendorSku.trim()) return say(`Type ${a.vendor}'s item number.`);
    if (!isMoreThanZero(a.packCount) || !isMoreThanZero(a.unitQty)) return say(`Fill in ${a.vendor}'s whole pack: how many, how big, and the measure.`);
    if (a.price.trim() !== "" && !money(a.price.trim())) return say(`Type ${a.vendor}'s price as a number, like 42.50.`);
    if ([...(item?.vendorSkus || []), ...added].some(v => v.vendor === a.vendor && text(v.vendorSku) === a.vendorSku.trim())) return say(`${a.vendor} ${a.vendorSku.trim()} is on this item already.`);
    const taken = others.find(i => i.vendorSkus.some(v => v.vendor === a.vendor && text(v.vendorSku) === a.vendorSku.trim())); if (taken) return say(`${a.vendor} ${a.vendorSku.trim()} is ${taken.name}'s number.`);
    added.push({ ...a, vendorSku: a.vendorSku.trim(), packCount: a.packCount.trim(), unitQty: a.unitQty.trim(), price: a.price.trim() });
  }
  if (Object.keys(skus).length) want.skus = skus; if (added.length) want.added = added; if (packs.length) want.packs = packs; if (f.right.look) want.look = true;
  const measures = [want.count?.measure || (ready ? had.base : null), ...added.map(a => a.unitUOM), ...Object.keys(skus).filter(id => packTouched(f.skus[id], was.skus[id])).map(id => f.skus[id].unitUOM), ...packs.map(k => k.unit)].filter(Boolean), keptIn = s?.native || measures[0];
  const odd = measures.find(m => !sameKind(m, keptIn)); if (odd) return say(`It's measured in ${unitName(known(keptIn))}, so ${unitName(known(odd))} can't be used for it.`);
  if (par !== "") {
    if (!parDecimal(par)) return say("Type the par as a number. Zero is fine.");
    if (parMoves || (old && want.count) || f.right.par) {
      if (!want.count && !ready) return say(unit === "each" ? "Type how much one holds before setting a par." : `Type how much one ${unit} holds before setting a par.`);
      if (f.active) want.par = par;
    }
  } else if (old && (newUnit || (want.count && !forUnit(item, old)))) return say(`The par was ${n3(old.quantity)} ${many(old.quantity, old.unit)}. Type it in ${many(2, unit)}.`);
  else if (old && parMoves) want.par = null;
  return { want };
}
const empty = w => !w || !Object.keys(w).length;

export function ItemsPage({ rid, user, items, areas, onRefresh, onSave, drafts, showToast }) {
  const edits = user?.role === "owner";
  const [setup, setSetup] = useState(null), [error, setError] = useState(""), [said, setSaid] = useState(""), [busy, setBusy] = useState(""), [find, setFind] = useState(""), [area, setArea] = useState("all"), [only, setOnly] = useState("all"), [epoch, setEpoch] = useState(0), [viewing, setViewing] = useState(null), [leaving, setLeaving] = useState(false);
  const { edit, setEdit, clear, begin, finish, fail } = useEdit(`item-page:${rid}`, drafts, () => { onRefresh(); setEpoch(n => n + 1); }), reads = useRef(0), live = useRef(true), top = useRef(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { const n = ++reads.current; readItemSetup(rid).then(d => { if (live.current && n === reads.current) setSetup(d); }).catch(e => live.current && n === reads.current && setError(`Couldn't read the sizes and pars: ${errorText(e)}`)); }, [rid, epoch]);
  const open = edit ? edit.was ? edit.code : "new" : viewing;
  useEffect(() => { top.current?.scrollIntoView?.({ block: "start" }); }, [open]);
  const refresh = () => { setError(""); setSaid(""); onRefresh(); setEpoch(n => n + 1); };
  const close = () => { if (edit?.again) { onRefresh(); setEpoch(n => n + 1); } clear(); setViewing(null); setLeaving(false); setError(""); };
  const places = [...new Set([...(areas?.length ? areas : DEFAULT_STORAGE_AREAS).map(a => a.name), ...items.map(i => i.storageArea).filter(Boolean)])];
  async function save(want, name) {
    const job = begin(want); setBusy("Saving…"); setError(""); setSaid(""); reads.current += 1;
    try {
      const r = await saveItem(rid, { code: job.code, was: job.was, want, sentAs: job.sentAs, prefix: areas?.find(a => a.name === job.form.storageArea)?.prefix || "IT" }, { refresh: onRefresh, save: onSave }, { onPart: p => live.current && setBusy(`Saving ${p}…`) });
      finish(job); if (!live.current) { showToast?.(`${name} is saved.`); return; }
      const newPack = Object.values(want.skus || {}).some(k => PACK.some(x => x in k)), dropped = job.was?.item.vendorSkus.filter(v => v.price != null && !newPack && !(want.skus?.[v.id] && "price" in want.skus[v.id]) && r.item.vendorSkus.some(x => x.id === v.id && x.price == null)).map(v => v.vendor) || [];
      setSetup(r.setup); setViewing(null); setLeaving(false); setSaid(`${r.item.name} is saved.${want.fields?.name && job.was && job.was.item.name !== r.item.name && api.prepSetupEnabled ? " Prep items made with it need a look on the Prep items page." : ""}${newPack ? " Open it again to type the new pack's price." : ""}${dropped.length ? ` Its price from ${dropped.join(" and ")} came from an invoice for the old size, so it has to be typed again.` : ""}`);
    } catch (e) {
      fail(job, e, { ...(e.made ? { code: e.made } : {}), ...(e.sentAs ? { sentAs: e.sentAs } : {}) });
      if (!live.current) showToast?.(`${name} isn't fully saved. Open Items and pars to finish.`);
    } finally { if (live.current) setBusy(""); }
  }
  const head = <div ref={top} className="scroll-mt-32 flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Items and pars</h1><p className="text-base text-jm-ink-2">What you buy: where it's kept, how it's counted, and how much to have.{edits ? "" : " An owner makes changes here."}</p></div>
    {!open && <div className="flex gap-2"><button type="button" className={alt} disabled={!!busy} onClick={refresh}>Refresh</button>{edits && setup && <button type="button" className={go} disabled={!!busy} onClick={() => { setSaid(""); setError(""); setEdit({ code: null, was: null, form: BLANK(places[0] || "") }); }}>Add an item</button>}</div>}</div>;
  const working = !!busy || !!edit?.saving, held = !!edit?.again, words = <>{(error || edit?.failed) && <p role="alert" className={bad}>{error || edit.failed}</p>}{said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}{working && <p role="status" className="text-base font-semibold text-jm-ink-strong">{busy || "Saving…"}</p>}</>;
  if (!setup) return <div className="space-y-4" data-testid="items-page">{head}{error ? <><p role="alert" className={bad}>{error}</p><button type="button" className={alt} onClick={refresh}>Try again</button></> : <p role="status">Loading the items…</p>}</div>;
  if (open) {
    // Measured from the item as it was opened, so a half-finished save and someone else's change don't move things under
    // a person's hands. A new item stays a new one here until all of it is saved.
    const now = open !== "new" && items.find(i => i.itemCode === open), item = edit ? edit.was?.item || null : now, s = edit ? edit.was?.setup : item && setup.by[item.itemCode];
    if (!edit && !item) return <div className="space-y-4" data-testid="items-page">{head}{words}<p className={note}>This item isn't on the list any more.</p><button type="button" className={alt} onClick={close}>Back to the list</button></div>;
    const form = edit ? edit.form : formOf(item, s), change = patch => { setLeaving(false); setSaid(""); setError(""); setEdit(edit ? { ...edit, failed: null, form: { ...form, ...patch } } : { code: item.itemCode, was: { item, setup: s }, form: { ...form, ...patch } }); };
    const { want, problem } = held ? { want: edit.again } : wantOf(item, s, form, items.filter(i => i.itemCode !== item?.itemCode)), dirty = edits && !!edit && (held || !item || !!problem || !empty(want));
    return <div className="space-y-4" data-testid="items-page">{head}<button type="button" className={alt} disabled={working} onClick={() => dirty ? setLeaving(true) : close()}>Back to the list</button>
      {leaving && <div role="alert" className={`${note} flex flex-wrap items-center gap-3`}><span>{held ? "This isn't finished. What was saved so far stays." : "What you changed isn't saved."}</span><button type="button" className={alt} onClick={close}>{held ? "Leave it there" : "Leave without saving"}</button><button type="button" className={alt} onClick={() => setLeaving(false)}>Stay here</button></div>}{!edits && words}
      {!item && api.catalogMappingEnabled && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Another store already buys it</summary><p className="text-base text-jm-ink-2">Use the same item, so both stores' costs and invoices line up.</p><div className="jm-big mt-3"><SharedCatalogLink restaurantId={rid} drafts={drafts} onLinked={refresh} showToast={showToast} /></div></details>}
      <ItemForm item={item} s={s} form={form} change={change} places={places} locked={!edits || working || held} edits={edits} />
      {edits && <section className={`${card} p-5 space-y-3`} aria-label="Save">{words}<div className="flex flex-wrap items-center gap-3"><button type="button" className={go} disabled={working || !dirty} onClick={() => problem ? setError(problem) : save(want, form.name.trim())}>{working ? "Saving…" : "Save"}</button><span className="text-base text-jm-ink-2">{!dirty ? "Nothing changed yet." : ""}</span></div></section>}</div>;
  }
  const q = find.trim().toLowerCase(), need = Object.fromEntries(items.map(i => [i.itemCode, missing(i, setup.by[i.itemCode])])), on = items.filter(i => i.active), off = items.filter(i => !i.active);
  const fits = i => (!q || [i.name, i.controlNumber, ...i.vendorSkus.map(v => v.vendorSku)].some(t => text(t).toLowerCase().includes(q))) && (area === "all" || (i.storageArea || "") === area) && (only === "all" || need[i.itemCode].includes(only));
  const sorted = list => [...list].sort((a, b) => a.name.localeCompare(b.name)), looking = !!q || area !== "all" || only !== "all", hits = sorted(on.filter(fits)), gone = sorted(off.filter(i => only === "all" && fits(i)));
  const row = i => { const s = setup.by[i.itemCode], par = parOf(s), c = s?.profiles.count, lack = need[i.itemCode]; return <div key={i.itemCode} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid={`item-${i.controlNumber}`}><div className="min-w-0"><b className="block text-lg text-jm-ink-strong">{i.name}</b>
    <span className="block text-base text-jm-ink">{par ? `Par ${n3(par.quantity)} ${many(par.quantity, par.unit)}` : "No par"}{c && !c.stale && c.unit !== known(c.base) ? `. ${c.unit === "each" ? "One" : `One ${c.unit}`} holds ${n3(measured(c.size, c.base).quantity)} ${unitName(measured(c.size, c.base).unit)}` : ""}{looking ? `. ${i.storageArea || "No area"}` : ""}</span>
    {i.active && lack.some(k => k !== "par") && <span className="block text-base text-jm-warn font-semibold">{lack.filter(k => k !== "par").map(k => MISSING[k]).join(". ")}</span>}</div><button type="button" className={alt} disabled={!!busy} aria-label={`Open ${i.name}`} onClick={() => { setViewing(i.itemCode); setSaid(""); setError(""); }}>Open</button></div>; };
  const count = k => on.filter(i => need[i.itemCode].includes(k)).length, groups = [...places, ""].map(p => [p, sorted(on.filter(i => (i.storageArea || "") === p))]).filter(([, l]) => l.length);
  return <div className="space-y-4" data-testid="items-page">{head}{words}
    <div className={`${card} p-5 flex flex-wrap gap-3 items-end`}><label className={`${label} grow`}>Find an item<input aria-label="Find an item" placeholder="Name or item number" className={`${box} w-full min-h-[56px] mt-1 font-normal text-lg`} value={find} onChange={e => setFind(e.target.value)} /></label>
      <label className={label}>Storage area<select aria-label="Storage area" className={`${box} block min-h-[56px] mt-1 font-normal`} value={area} onChange={e => setArea(e.target.value)}><option value="all">All areas</option>{places.map(p => <option key={p} value={p}>{p}</option>)}<option value="">No area</option></select></label>
      <label className={label}>Show<select aria-label="Show" className={`${box} block min-h-[56px] mt-1 font-normal`} value={only} onChange={e => setOnly(e.target.value)}><option value="all">Everything</option>{Object.keys(MISSING).map(k => [k, count(k)]).filter(([k, n]) => n || only === k).map(([k, n]) => <option key={k} value={k}>{MISSING[k]}: {n}</option>)}</select></label></div>
    {looking ? <section className={card + " p-5"} aria-label="Matches"><h2 className={h2}>{hits.length === 1 ? "1 item" : `${hits.length} items`}</h2>{hits.map(row)}{!hits.length && <p className="text-base mt-2">Nothing matches.</p>}</section>
      : groups.length ? groups.map(([p, list]) => <details key={p} className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">{p || "No storage area"}: {list.length}</summary>{list.map(row)}</details>) : <p className="text-base">No items here yet.</p>}
    {!!gone.length && <details className={card + " p-5"} open={!!q || undefined}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Not used here now: {gone.length}</summary>{gone.map(row)}</details>}
  </div>;
}

function ItemForm({ item, s, form: f, change, places, locked, edits }) {
  const shared = item?.sharedStoreCount > 1, unit = unitOf(f), plainUnit = measureOnly(unit), bought = !item || !!s, c = s?.profiles.count, old = parOf(s), fitting = list => s?.native ? list.filter(u => sameKind(u, s.native)) : list;
  // What one holds and the par belong to the unit they were typed for, so another unit starts them empty; going back brings the saved ones back.
  const setUnit = value => { const was = item && formOf(item, s), next = unitOf({ countUnit: value }), back = was && next === unitOf(was); change({ countUnit: value, ...(next === unit ? {} : back ? { size: was.size, measure: was.measure, par: was.par } : { size: "", par: "" }) }); };
  const sku = (id, patch) => change({ skus: { ...Object.fromEntries(Object.entries(f.skus).map(([k, v]) => [k, patch.preferred && k !== id ? { ...v, preferred: false } : v])), [id]: { ...(f.skus[id] || skuForm(item.vendorSkus.find(v => v.id === id))), ...patch } }, ...(patch.preferred ? { added: f.added.map(a => ({ ...a, preferred: false })) } : {}) });
  const more = (i, patch) => change({ added: f.added.map((a, n) => n === i ? { ...a, ...patch } : patch.preferred ? { ...a, preferred: false } : a), ...(patch.preferred ? { skus: Object.fromEntries(Object.entries(f.skus).map(([k, v]) => [k, { ...v, preferred: false }])) } : {}) });
  const check = (name, value, onChange, hint) => <label className="flex items-center gap-3 text-base font-semibold text-jm-ink-strong min-h-[44px]"><input type="checkbox" aria-label={name} className="w-6 h-6" checked={value} disabled={locked} onChange={e => onChange(e.target.checked)} /><span>{name}{hint && <span className="block font-normal text-jm-ink-2">{hint}</span>}</span></label>;
  // "This is right as it stands": said on purpose, so nothing is confirmed just because the page was open.
  const right = (key, words, what = true) => { const on = f.right[key] === what; return <button type="button" aria-pressed={on} className={`${alt} ${on ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} disabled={locked} onClick={() => change({ right: { ...f.right, [key]: on ? false : what } })}>{on ? `${words}. Save to finish` : words}</button>; };
  // One supplier's line. A new pack needs a new price, so the price waits until the pack is saved.
  const line = (id, key, who, v, set, held, moved, extra) => <div key={id} className="border-t border-jm-line pt-3 space-y-2" data-testid="supplier">{who}
    <div className="flex flex-wrap items-center gap-2 text-base"><span>One</span><select aria-label={`How ${key} is sold`} className={`${box} min-h-[52px]`} value={v.purchaseUnit} disabled={locked || held} onChange={e => set({ purchaseUnit: e.target.value })}>{[...new Set([v.purchaseUnit, ...PURCHASE_UNITS])].filter(Boolean).map(u => <option key={u} value={u}>{u}</option>)}</select><span>holds</span>
      <input aria-label={`Packs in ${key}`} inputMode="decimal" className={`${num} !w-24`} value={v.packCount} disabled={locked || held} onChange={e => set({ packCount: e.target.value })} /><span>of</span><input aria-label={`Size of each pack in ${key}`} inputMode="decimal" className={`${num} !w-24`} value={v.unitQty} disabled={locked || held} onChange={e => set({ unitQty: e.target.value })} />
      <select aria-label={`Pack measure in ${key}`} className={`${box} min-h-[52px]`} value={v.unitUOM} disabled={locked || held} onChange={e => set({ unitUOM: e.target.value })}>{!v.unitUOM && <option value="">Pick one</option>}{[...new Set([v.unitUOM, ...fitting(PACK_UNITS)])].filter(Boolean).map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select></div>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2"><label className={label}>Price $<input aria-label={`Price of ${key}`} inputMode="decimal" className={`${num} ml-2`} value={moved ? "" : v.price} disabled={locked || moved} onChange={e => set({ price: e.target.value })} /></label>{moved && <span className="text-base text-jm-ink-2">Save the new pack first, then type its price.</span>}<label className="flex items-center gap-3 text-base font-semibold text-jm-ink-strong min-h-[44px]"><input type="radio" name="buy-first" aria-label={`Buy it from ${key} first`} className="w-6 h-6" checked={v.preferred} disabled={locked} onChange={() => set({ preferred: true })} />Buy it here first</label>{extra}</div></div>;
  return <>
    <section className={`${card} p-5 space-y-3`} aria-label="The item"><h2 className={h2}>{item ? item.name : "A new item"}</h2>{item && !item.active && <p className={note}>Not used here now. It isn't ordered, and it keeps its history.</p>}
      <div className="grid gap-3 md:grid-cols-2"><label className={label}>Name<input aria-label="Item name" className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={200} value={f.name} disabled={locked || shared} onChange={e => change({ name: e.target.value })} /></label>
        <label className={label}>Storage area<select aria-label="Where it's kept" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={f.storageArea} disabled={locked} onChange={e => change({ storageArea: e.target.value })}><option value="">No area</option>{places.map(p => <option key={p} value={p}>{p}</option>)}</select></label></div>
      {shared && <p className="text-base text-jm-ink-2">Another store buys this too, so its name and packs stay the same for both.</p>}{item && !shared && edits && f.name.trim() !== item.name && api.prepSetupEnabled && <p className="text-base text-jm-warn font-semibold">Prep items made with this will need a look after a new name.</p>}
      <div className="flex flex-wrap gap-x-6">{check("Count it", f.countActive, v => change({ countActive: v }), "It's on the item count.")}{check("Order it", f.orderEnabled, v => change({ orderEnabled: v }), "It's on the order page.")}{check("Track it in sales", f.salesTracked, v => change({ salesTracked: v }), "What Toast sells is taken off it.")}</div>
      {item?.needsReview && <div className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>Marked for a look when it was brought in.</span>{edits && right("look", "I looked, it's right")}</div>}</section>
    {!bought && <p className={note}>This isn't something bought by the case, so it has no size, par or supplier here.</p>}{bought && <>
    <section className={`${card} p-5 space-y-3`} aria-label="How it's counted"><h2 className={h2}>How it's counted</h2>
      <div className="flex flex-wrap items-center gap-2 text-base"><span>Counted by the</span><input aria-label="Counted by" list="count-units" className={`${box} w-36 min-h-[52px]`} maxLength={40} value={f.countUnit} disabled={locked} onChange={e => setUnit(e.target.value)} /><datalist id="count-units">{COUNT_UNITS.map(u => <option key={u} value={u} />)}</datalist>
        {!plainUnit && <><span>. {unit === "each" ? "One" : `One ${unit || "of them"}`} holds</span><input aria-label="How much one holds" inputMode="decimal" className={num} value={f.size} disabled={locked} onChange={e => change({ size: e.target.value })} /><select aria-label="Measured in" className={`${box} min-h-[52px]`} value={f.measure} disabled={locked} onChange={e => change({ measure: e.target.value })}>{[...new Set([f.measure, ...fitting(SIZE_UNITS)])].map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select></>}</div>
      {c?.stale && <div className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>{forUnit(item, c) ? "Something about this item changed after this size was confirmed." : `This was set when it was counted by the ${unitName(c.unit)}.${plainUnit ? "" : ` Type how much one ${unit} holds.`}`}</span>{edits && (forUnit(item, c) || plainUnit) && right("count", plainUnit && !forUnit(item, c) ? `Yes, it's counted by the ${unitName(known(unit))}` : "This size is right")}</div>}{!c && item && <div className="flex flex-wrap items-center gap-3"><p className="text-base text-jm-ink-2">Not set yet. A count can't be turned into weight or dollars until it is.</p>{edits && plainUnit && right("count", `Yes, it's counted by the ${unitName(known(unit))}`)}</div>}{!s?.native && <p className="text-base text-jm-ink-2">Weight, volume or each can't change after the first save.</p>}</section>
    <section className={`${card} p-5 space-y-3`} aria-label="How much to have"><h2 className={h2}>Par</h2><label className={`${label} flex flex-wrap items-center gap-2`}>Keep<input aria-label="Par" inputMode="decimal" className={num} value={f.par} disabled={locked || !f.active} onChange={e => change({ par: e.target.value })} /><span className="font-normal">{many(f.par === "" ? 2 : f.par, unit) || "of them"} on hand</span></label>
      {old && !old.right && <div className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>This par was set at {n3(old.quantity)} {many(old.quantity, old.unit)}, before the way it's counted changed.{forUnit(item, old) ? "" : ` Type it in ${many(2, unit)}.`}</span>{edits && countReady(s) && forUnit(item, old) && right("par", "This par is right")}</div>}{old?.right && s.par.review.recorded_at && <p className="text-base text-jm-ink-2">Set {new Date(s.par.review.recorded_at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}.</p>}{!old && <p className="text-base text-jm-ink-2">No par yet. Leave it blank if there isn't one.</p>}</section>
    <section className={`${card} p-5 space-y-3`} aria-label="Who sells it"><h2 className={h2}>Who sells it</h2>{!item?.vendorSkus.length && !f.added.length && <p className="text-base">No supplier yet.</p>}
      {(item?.vendorSkus || []).map(v => { const x = f.skus[v.id] || skuForm(v), was = skuForm(v), key = `${v.vendor}${v.vendorSku && v.vendorSku !== v.id ? ` ${v.vendorSku}` : " (no item number)"}`, moved = packTouched(x, was), saved = s?.profiles[v.id], odd = saved && !same(saved.size, packSize(v) && toBase(packSize(v), v.unitUOM, saved.base)) ? amountText(saved.size, saved.base) : null; return line(v.id, key, <b className="block text-lg text-jm-ink-strong">{cap(key)}{v.packDescription ? <span className="font-normal text-base text-jm-ink-2">, {v.packDescription}</span> : ""}</b>, x, patch => sku(v.id, patch), shared, moved, <>{check(`Can buy it from ${key}`, x.available, on => sku(v.id, { available: on }))}{odd && !moved && <span className="text-base text-jm-ink-2">Saved as holding {odd}, not what the pack says.</span>}{edits && !moved && odd && saved.stale && right(v.id, `${odd} is right`, "kept")}{edits && !moved && !!packSize(v) && (odd || !packReady(s, v)) && right(v.id, odd ? `It holds ${amountText(toBase(packSize(v), v.unitUOM, saved.base) || packSize(v), saved.base)}` : "This pack is right")}{!moved && v.price == null && !!v.priceIssues?.length && <span className="text-base text-jm-warn font-semibold">The old price was set aside. Type it again.</span>}</>); })}
      {f.added.map((a, i) => line(`new-${i}`, `new supplier ${i + 1}`, <div className="flex flex-wrap items-end gap-2"><label className={label}>Supplier<select aria-label={`Supplier ${i + 1}`} className={`${box} block min-h-[52px] mt-1 font-normal`} value={a.vendor} disabled={locked} onChange={e => more(i, { vendor: e.target.value })}>{VENDORS.map(v => <option key={v} value={v}>{v}</option>)}</select></label><label className={label}>Their item number<input aria-label={`Item number ${i + 1}`} className={`${box} block w-44 min-h-[52px] mt-1 font-normal`} maxLength={80} value={a.vendorSku} disabled={locked} onChange={e => more(i, { vendorSku: e.target.value })} /></label><button type="button" className={alt} disabled={locked} aria-label={`Take off new supplier ${i + 1}`} onClick={() => change({ added: f.added.filter((x, n) => n !== i) })}>Take off</button></div>, a, patch => more(i, patch), false, false, null))}
      {edits && <button type="button" className={alt} disabled={locked} onClick={() => change({ added: [...f.added, newSku(!item?.vendorSkus.length && !f.added.length)] })}>Add a supplier</button>}</section></>}
    {item && edits && <section className={`${card} p-5 flex flex-wrap items-center gap-3`} aria-label="Use it here"><button type="button" className={alt} disabled={locked} onClick={() => change(f.active ? { active: false, orderEnabled: false, salesTracked: false } : { active: true, orderEnabled: true, salesTracked: !!item.salesTracked })}>{f.active ? "Stop using it here" : "Use it here again"}</button><span className="text-base text-jm-ink-2">{f.active ? "It comes off orders. Its counts and invoices are kept." : f.active !== item.active ? "Save to finish." : ""}</span></section>}
  </>;
}
