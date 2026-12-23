import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { DEFAULT_STORAGE_AREAS, PURCHASE_UNITS, VENDORS } from "../lib/calc";
import { parDecimal } from "../lib/inventoryPars";
import { COUNT_UNITS, FIELDS, known, MISSING, missing, PACK_UNITS, packReady, packSize, parOf, readItemSetup, sameKind, saveItem, SIZE_UNITS, SKU_FIELDS } from "../lib/itemSetup";
import { isMoreThanZero, measured, same, unitName } from "../lib/prepSetup";
import { useRetainedDraft } from "../lib/saveIntegrity";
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
export function formOf(item, s) {
  const c = s?.profiles.count, m = c && measured(c.size, c.base);
  return { name: item.name, storageArea: item.storageArea || "", countActive: !!item.countActive, orderEnabled: !!item.orderEnabled, active: !!item.active, countUnit: item.countUnit || "", size: m ? m.quantity : "", measure: m ? m.unit : SIZE_UNITS.includes(known(item.baseUnit)) ? known(item.baseUnit) : "lb", par: parOf(s)?.quantity ?? "", skus: Object.fromEntries(item.vendorSkus.map(v => [v.id, skuForm(v)])), added: [] };
}
const BLANK = area => ({ name: "", storageArea: area, countActive: true, orderEnabled: true, active: true, countUnit: "case", size: "", measure: "lb", par: "", skus: {}, added: [newSku(true)] });

// What Save would send: only what differs from the item as it stands, plus a size that has to be confirmed again.
export function wantOf(item, s, f) {
  const say = problem => ({ problem }), want = {}, fields = {}, was = item && formOf(item, s), unit = f.countUnit.trim().toLowerCase();
  if (!f.name.trim()) return say("Type a name.");
  for (const k of FIELDS) { const v = typeof f[k] === "string" ? (k === "countUnit" ? unit : f[k].trim()) : f[k]; if (!item || v !== (k === "countUnit" ? text(item[k]) : was[k])) fields[k] = v; }
  if (!unit) return say("Say what it's counted by, like case or bag.");
  if (Object.keys(fields).length) want.fields = fields;
  const plainUnit = SIZE_UNITS.includes(known(unit)) || unit === "g" || unit === "kg", size = plainUnit ? "1" : f.size.trim(), measure = plainUnit ? known(unit) : f.measure, had = s?.profiles.count;
  if (!item || size) {
    if (!isMoreThanZero(size)) return say(`Type how much one ${unit} holds.`);
    const now = had && !had.stale && measured(had.size, had.base);
    if (!now || fields.countUnit || !(was.size === size && was.measure === measure)) want.count = { size, measure };
  }
  const skus = {}, added = [];
  for (const v of item?.vendorSkus || []) {
    const x = f.skus[v.id], old = skuForm(v), diff = Object.fromEntries(SKU_FIELDS.filter(k => x && (["packCount", "unitQty", "price"].includes(k) ? x[k].trim() !== old[k] : x[k] !== old[k])).map(k => [k, typeof x[k] === "string" ? x[k].trim() : x[k]]));
    if (!Object.keys(diff).length) { if (x?.available && packSize(v) && !packReady(s, v) && s?.profiles[v.id]) (want.packs ||= []).push(v.id); continue; }
    if (("packCount" in diff || "unitQty" in diff || "unitUOM" in diff) && !(isMoreThanZero(x.packCount) && isMoreThanZero(x.unitQty) && x.unitUOM)) return say(`Fill in ${v.vendor}'s whole pack: how many, how big, and the measure.`);
    if (diff.price && !/^\d+(\.\d{1,4})?$/.test(diff.price)) return say(`Type ${v.vendor}'s price as a number, like 42.50.`);
    if ("price" in diff && diff.price === "") diff.price = null; skus[v.id] = diff;
  }
  for (const a of f.added) {
    if (!a.vendorSku.trim() && a.packCount === "" && a.unitQty === "" && a.price === "") { if (item || f.added.length > 1) return say("Fill in the new supplier line, or take it off."); continue; }
    if (!a.vendorSku.trim()) return say(`Type ${a.vendor}'s item number.`);
    if (!isMoreThanZero(a.packCount) || !isMoreThanZero(a.unitQty)) return say(`Fill in ${a.vendor}'s whole pack: how many, how big, and the measure.`);
    if (a.price !== "" && !/^\d+(\.\d{1,4})?$/.test(a.price.trim())) return say(`Type ${a.vendor}'s price as a number, like 42.50.`);
    if ([...(item?.vendorSkus || []), ...added].some(v => v.vendor === a.vendor && text(v.vendorSku) === a.vendorSku.trim())) return say(`${a.vendor} ${a.vendorSku.trim()} is on this item already.`);
    added.push({ ...a, vendorSku: a.vendorSku.trim(), packCount: a.packCount.trim(), unitQty: a.unitQty.trim(), price: a.price.trim() });
  }
  if (Object.keys(skus).length) want.skus = skus; if (added.length) want.added = added;
  const measures = [want.count?.measure || (had && !had.stale ? had.base : null), ...added.map(a => a.unitUOM), ...Object.entries(skus).filter(([, d]) => "unitUOM" in d || "unitQty" in d).map(([id]) => f.skus[id].unitUOM)].filter(Boolean), keptIn = s?.native || measures[0];
  const odd = measures.find(m => !sameKind(m, keptIn)); if (odd) return say(`It's measured in ${unitName(known(keptIn))}, so ${unitName(known(odd))} can't be used for it.`);
  const par = f.par.trim(), old = parOf(s);
  if (par !== "") { if (!parDecimal(par)) return say("Type the par as a number. Zero is fine."); if (!size) return say(`Type how much one ${unit} holds before setting a par.`); if (f.active && (!old || !old.right || !same(old.quantity, par) || want.count)) want.par = par; }
  else if (old) want.par = null;
  return { want };
}
const empty = w => !w || !Object.keys(w).length;

export function ItemsPage({ rid, user, items, areas, onRefresh, onSave, drafts, showToast }) {
  const edits = user?.role === "owner";
  const [setup, setSetup] = useState(null), [error, setError] = useState(""), [said, setSaid] = useState(""), [busy, setBusy] = useState(""), [find, setFind] = useState(""), [area, setArea] = useState("all"), [only, setOnly] = useState("all"), [epoch, setEpoch] = useState(0), [viewing, setViewing] = useState(null), [leaving, setLeaving] = useState(false);
  const [edit, setEdit, doneWith] = useRetainedDraft(`item-page:${rid}`, null, drafts), reads = useRef(0), live = useRef(true), top = useRef(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { const n = ++reads.current; readItemSetup(rid).then(d => { if (live.current && n === reads.current) setSetup(d); }).catch(e => live.current && n === reads.current && setError(`Couldn't read the sizes and pars: ${errorText(e)}`)); }, [rid, epoch]);
  const open = edit ? edit.code || "new" : viewing;
  useEffect(() => { top.current?.scrollIntoView?.({ block: "start" }); }, [open]);
  const refresh = () => { setError(""); setSaid(""); onRefresh(); setEpoch(n => n + 1); };
  const close = () => { if (edit) doneWith(edit, null); setViewing(null); setLeaving(false); setError(""); };
  const places = [...new Set([...(areas?.length ? areas : DEFAULT_STORAGE_AREAS).map(a => a.name), ...items.map(i => i.storageArea).filter(Boolean)])];
  async function save(job, want, name) {
    const reset = () => { setEdit(null); drafts?.delete(`item-page:${rid}`); };
    setBusy("Saving…"); setError(""); setSaid(""); reads.current += 1;
    try {
      const r = await saveItem(rid, { code: job.code, was: job.was, want: { ...want, sent: job.sent }, tried: job.tried, prefix: areas?.find(a => a.name === job.form.storageArea)?.prefix || "IT" }, { refresh: onRefresh, save: onSave }, { onPart: p => live.current && setBusy(`Saving ${p}…`) });
      if (job === edit) doneWith(job, null); if (!live.current) { showToast?.(`${name} is saved.`); return; }
      setSetup(r.setup); setViewing(null); setLeaving(false); setSaid(`${r.item.name} is saved.${want.fields?.name && job.code && api.prepSetupEnabled ? " Prep items made with it need a look on the Prep items page." : ""}${Object.values(want.skus || {}).some(k => "packCount" in k || "unitQty" in k || "unitUOM" in k || "purchaseUnit" in k) ? " Open it again to type the new pack's price." : ""}`);
    } catch (e) {
      // Saved so far: the rest goes on with the item that exists now. A new item whose answer was lost may exist too.
      if (!e.stop && job === edit) setEdit(f => f ? { ...f, tried: [...(f.tried || []), want], ...(job.code ? {} : e.made ? { code: e.made, was: null } : e.sent ? { sent: true } : {}) } : f);
      if (!live.current) { showToast?.(`${name} isn't fully saved. Open Items and pars to finish.`); return; }
      const some = e.done?.length ? ` Saved so far: ${e.done.join(", ")}.` : "", again = e.stop ? "" : " Press Save again to carry on.";
      setError(e?.response || e.stop || e.sent || !e.part ? `${errorText(e)}${some}${again}` : `No answer came back while saving ${e.part}.${some}${again}`);
      if (e.stop || (!e.done?.length && e.response)) return;
      // Read what landed. When that's all of it, this save is finished.
      try { const now = await onRefresh(), s = await readItemSetup(rid), code = job.code || e.made, item = code && now?.items.find(i => i.itemCode === code); if (!live.current) return; setSetup(s);
        if (item && empty(wantOf(item, s.by[code], job.form).want || { more: 1 })) { reset(); setViewing(null); setError(""); setSaid(`${item.name} is saved.`); } } catch { /* the message above already says to try again */ }
    } finally { if (live.current) setBusy(""); }
  }
  const head = <div ref={top} className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Items and pars</h1><p className="text-base text-jm-ink-2">What you buy: where it's kept, how it's counted, and how much to have.{edits ? "" : " An owner makes changes here."}</p></div>
    {!open && <div className="flex gap-2"><button type="button" className={alt} disabled={!!busy} onClick={refresh}>Refresh</button>{edits && setup && <button type="button" className={go} disabled={!!busy} onClick={() => { setSaid(""); setError(""); setEdit({ code: null, was: null, form: BLANK(places[0] || "") }); }}>Add an item</button>}</div>}</div>;
  const words = <>{error && <p role="alert" className={bad}>{error}</p>}{said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}{busy && <p role="status" className="text-base font-semibold text-jm-ink-strong">{busy}</p>}</>;
  if (!setup) return <div className="space-y-4" data-testid="items-page">{head}{error ? <><p role="alert" className={bad}>{error}</p><button type="button" className={alt} onClick={refresh}>Try again</button></> : <p role="status">Loading the items…</p>}</div>;
  if (open) {
    const item = open === "new" ? null : items.find(i => i.itemCode === open), s = item && setup.by[item.itemCode];
    if (open !== "new" && !item) return <div className="space-y-4" data-testid="items-page">{head}{words}<p className={note}>This item isn't on the list any more.</p><button type="button" className={alt} onClick={close}>Back to the list</button></div>;
    const form = edit ? edit.form : formOf(item, s), change = patch => { setLeaving(false); setSaid(""); setEdit(edit ? { ...edit, form: { ...form, ...patch } } : { code: item.itemCode, was: { item, setup: s }, form: { ...form, ...patch } }); };
    const { want, problem } = wantOf(item, s, form), dirty = edits && (!item || !!problem || !empty(want)), typed = !!edit && dirty;
    return <div className="space-y-4" data-testid="items-page">{head}<button type="button" className={alt} disabled={!!busy} onClick={() => typed ? setLeaving(true) : close()}>Back to the list</button>
      {leaving && <div role="alert" className={`${note} flex flex-wrap items-center gap-3`}><span>What you changed isn't saved.</span><button type="button" className={alt} onClick={close}>Leave without saving</button><button type="button" className={alt} onClick={() => setLeaving(false)}>Stay here</button></div>}{words}
      {!item && api.catalogMappingEnabled && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Another store already buys it</summary><p className="text-base text-jm-ink-2">Use the same item, so both stores' costs and invoices line up.</p><div className="jm-big mt-3"><SharedCatalogLink restaurantId={rid} drafts={drafts} onLinked={refresh} showToast={showToast} /></div></details>}
      <ItemForm item={item} s={s} form={form} change={change} places={places} locked={!edits || !!busy} edits={edits} />
      {edits && <section className={`${card} p-5 flex flex-wrap items-center gap-3`} aria-label="Save"><button type="button" className={go} disabled={!!busy || !dirty} onClick={() => problem ? setError(problem) : save(edit || { code: item.itemCode, was: { item, setup: s }, form }, want, form.name.trim())}>{busy ? "Saving…" : "Save"}</button><span className="text-base text-jm-ink-2">{!dirty ? "Nothing changed yet." : item && !edit ? "A size changed since it was last confirmed. Save if what's here is right." : ""}</span></section>}</div>;
  }
  const q = find.trim().toLowerCase(), need = Object.fromEntries(items.map(i => [i.itemCode, missing(i, setup.by[i.itemCode])])), on = items.filter(i => i.active), off = items.filter(i => !i.active);
  const fits = i => (!q || [i.name, i.controlNumber, ...i.vendorSkus.map(v => v.vendorSku)].some(t => text(t).toLowerCase().includes(q))) && (area === "all" || (i.storageArea || "") === area) && (only === "all" || need[i.itemCode].includes(only));
  const sorted = list => [...list].sort((a, b) => a.name.localeCompare(b.name)), looking = !!q || area !== "all" || only !== "all", hits = sorted(on.filter(fits)), gone = sorted(off.filter(i => only === "all" && fits(i)));
  const row = i => { const s = setup.by[i.itemCode], par = parOf(s), c = s?.profiles.count, lack = need[i.itemCode]; return <div key={i.itemCode} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid={`item-${i.controlNumber}`}><div className="min-w-0"><b className="block text-lg text-jm-ink-strong">{i.name}</b>
    <span className="block text-base text-jm-ink">{par ? `Par ${n3(par.quantity)} ${par.unit}` : "No par"}{c && !c.stale && c.unit !== known(c.base) ? `. A ${c.unit} holds ${n3(measured(c.size, c.base).quantity)} ${unitName(measured(c.size, c.base).unit)}` : ""}{looking ? `. ${i.storageArea || "No area"}` : ""}</span>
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
  const shared = item?.sharedStoreCount > 1, unit = f.countUnit.trim().toLowerCase(), plainUnit = SIZE_UNITS.includes(known(unit)) || unit === "g" || unit === "kg", c = s?.profiles.count, old = parOf(s), fitting = list => s?.native ? list.filter(u => sameKind(u, s.native)) : list;
  const sku = (id, patch) => change({ skus: { ...Object.fromEntries(Object.entries(f.skus).map(([k, v]) => [k, patch.preferred && k !== id ? { ...v, preferred: false } : v])), [id]: { ...f.skus[id], ...patch } }, ...(patch.preferred ? { added: f.added.map(a => ({ ...a, preferred: false })) } : {}) });
  const more = (i, patch) => change({ added: f.added.map((a, n) => n === i ? { ...a, ...patch } : patch.preferred ? { ...a, preferred: false } : a), ...(patch.preferred ? { skus: Object.fromEntries(Object.entries(f.skus).map(([k, v]) => [k, { ...v, preferred: false }])) } : {}) });
  const check = (name, value, onChange, hint) => <label className="flex items-center gap-3 text-base font-semibold text-jm-ink-strong min-h-[44px]"><input type="checkbox" aria-label={name} className="w-6 h-6" checked={value} disabled={locked} onChange={e => onChange(e.target.checked)} /><span>{name}{hint && <span className="block font-normal text-jm-ink-2">{hint}</span>}</span></label>;
  // One supplier's line. A new pack needs a new price, so the price waits until the pack is saved.
  const line = (key, who, v, set, held, moved, extra) => <div key={key} className="border-t border-jm-line pt-3 space-y-2" data-testid="supplier">{who}
    <div className="flex flex-wrap items-center gap-2 text-base"><span>One</span><select aria-label={`How ${key} is sold`} className={`${box} min-h-[52px]`} value={v.purchaseUnit} disabled={locked || held} onChange={e => set({ purchaseUnit: e.target.value })}>{[...new Set([v.purchaseUnit, ...PURCHASE_UNITS])].filter(Boolean).map(u => <option key={u} value={u}>{u}</option>)}</select><span>holds</span>
      <input aria-label={`Packs in ${key}`} inputMode="decimal" className={`${num} !w-24`} value={v.packCount} disabled={locked || held} onChange={e => set({ packCount: e.target.value })} /><span>of</span><input aria-label={`Size of each pack in ${key}`} inputMode="decimal" className={`${num} !w-24`} value={v.unitQty} disabled={locked || held} onChange={e => set({ unitQty: e.target.value })} />
      <select aria-label={`Pack measure in ${key}`} className={`${box} min-h-[52px]`} value={v.unitUOM} disabled={locked || held} onChange={e => set({ unitUOM: e.target.value })}>{!v.unitUOM && <option value="">Pick one</option>}{[...new Set([v.unitUOM, ...fitting(PACK_UNITS)])].filter(Boolean).map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select></div>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2"><label className={label}>Price $<input aria-label={`Price of ${key}`} inputMode="decimal" className={`${num} ml-2`} value={moved ? "" : v.price} disabled={locked || moved} onChange={e => set({ price: e.target.value })} /></label>{moved && <span className="text-base text-jm-ink-2">Save the new pack first, then type its price.</span>}{check(`Buy it from ${key} first`, v.preferred, on => on && set({ preferred: true }))}{extra}</div></div>;
  return <>
    <section className={`${card} p-5 space-y-3`} aria-label="The item"><h2 className={h2}>{item ? item.name : "A new item"}</h2>{item && !item.active && <p className={note}>Not used here now. It isn't ordered, and it keeps its history.</p>}
      <div className="grid gap-3 md:grid-cols-2"><label className={label}>Name<input aria-label="Item name" className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={200} value={f.name} disabled={locked || shared} onChange={e => change({ name: e.target.value })} /></label>
        <label className={label}>Storage area<select aria-label="Where it's kept" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={f.storageArea} disabled={locked} onChange={e => change({ storageArea: e.target.value })}><option value="">No area</option>{places.map(p => <option key={p} value={p}>{p}</option>)}</select></label></div>
      {shared && <p className="text-base text-jm-ink-2">Another store buys this too, so its name and packs stay the same for both.</p>}{item && !shared && edits && f.name.trim() !== item.name && api.prepSetupEnabled && <p className="text-base text-jm-warn font-semibold">Prep items made with this will need a look after a new name.</p>}
      <div className="flex flex-wrap gap-x-6">{check("Count it", f.countActive, v => change({ countActive: v }), "It's on the item count.")}{check("Order it", f.orderEnabled, v => change({ orderEnabled: v }), "It's on the order page.")}</div></section>
    <section className={`${card} p-5 space-y-3`} aria-label="How it's counted"><h2 className={h2}>How it's counted</h2>
      <div className="flex flex-wrap items-center gap-2 text-base"><span>Counted by the</span><input aria-label="Counted by" list="count-units" className={`${box} w-36 min-h-[52px]`} maxLength={40} value={f.countUnit} disabled={locked} onChange={e => change({ countUnit: e.target.value })} /><datalist id="count-units">{COUNT_UNITS.map(u => <option key={u} value={u} />)}</datalist>
        {!plainUnit && <><span>. One {unit || "of them"} holds</span><input aria-label="How much one holds" inputMode="decimal" className={num} value={f.size} disabled={locked} onChange={e => change({ size: e.target.value })} /><select aria-label="Measured in" className={`${box} min-h-[52px]`} value={f.measure} disabled={locked} onChange={e => change({ measure: e.target.value })}>{[...new Set([f.measure, ...fitting(SIZE_UNITS)])].map(u => <option key={u} value={u}>{unitName(u)}</option>)}</select></>}</div>
      {c?.stale && <p className={note}>What it's counted by changed after this size was confirmed. Check it and save.</p>}{!c && item && <p className="text-base text-jm-ink-2">Not set yet. A count can't be turned into weight or dollars until it is.</p>}{!s?.native && <p className="text-base text-jm-ink-2">Weight, volume or each can't change after the first save.</p>}</section>
    <section className={`${card} p-5 space-y-3`} aria-label="How much to have"><h2 className={h2}>Par</h2><label className={`${label} flex flex-wrap items-center gap-2`}>Keep<input aria-label="Par" inputMode="decimal" className={num} value={f.par} disabled={locked || !f.active} onChange={e => change({ par: e.target.value })} /><span className="font-normal">{unit || "of them"} on hand</span></label>
      {old && !old.right && <p className={note}>This par was set at {n3(old.quantity)} {old.unit}, before the way it's counted changed. Check it and save.</p>}{!old && <p className="text-base text-jm-ink-2">No par yet. Leave it blank if there isn't one.</p>}</section>
    <section className={`${card} p-5 space-y-3`} aria-label="Who sells it"><h2 className={h2}>Who sells it</h2>{!item?.vendorSkus.length && !f.added.length && <p className="text-base">No supplier yet.</p>}
      {(item?.vendorSkus || []).map(v => { const x = f.skus[v.id] || skuForm(v), was = skuForm(v), key = `${v.vendor}${v.vendorSku && v.vendorSku !== v.id ? ` ${v.vendorSku}` : ""}`; return line(key, <b className="block text-lg text-jm-ink-strong">{cap(key)}{v.packDescription ? <span className="font-normal text-base text-jm-ink-2">, {v.packDescription}</span> : ""}</b>, x, patch => sku(v.id, patch), shared, ["purchaseUnit", "packCount", "unitQty", "unitUOM"].some(k => x[k] !== was[k]), check(`Can buy it from ${key}`, x.available, on => sku(v.id, { available: on }))); })}
      {f.added.map((a, i) => line(`new supplier ${i + 1}`, <div className="flex flex-wrap items-end gap-2"><label className={label}>Supplier<select aria-label={`Supplier ${i + 1}`} className={`${box} block min-h-[52px] mt-1 font-normal`} value={a.vendor} disabled={locked} onChange={e => more(i, { vendor: e.target.value })}>{VENDORS.map(v => <option key={v} value={v}>{v}</option>)}</select></label><label className={label}>Their item number<input aria-label={`Item number ${i + 1}`} className={`${box} block w-44 min-h-[52px] mt-1 font-normal`} maxLength={80} value={a.vendorSku} disabled={locked} onChange={e => more(i, { vendorSku: e.target.value })} /></label><button type="button" className={alt} disabled={locked} aria-label={`Take off new supplier ${i + 1}`} onClick={() => change({ added: f.added.filter((x, n) => n !== i) })}>Take off</button></div>, a, patch => more(i, patch), false, false, null))}
      {edits && <button type="button" className={alt} disabled={locked} onClick={() => change({ added: [...f.added, newSku(!item?.vendorSkus.length && !f.added.length)] })}>Add a supplier</button>}</section>
    {item && edits && <section className={`${card} p-5 flex flex-wrap items-center gap-3`} aria-label="Use it here"><button type="button" className={alt} disabled={locked} onClick={() => change(f.active ? { active: false, orderEnabled: false } : { active: true, orderEnabled: true })}>{f.active ? "Stop using it here" : "Use it here again"}</button><span className="text-base text-jm-ink-2">{f.active ? "It comes off orders. Its counts and invoices are kept." : f.active !== item.active ? "Save to finish." : ""}</span></section>}
  </>;
}
