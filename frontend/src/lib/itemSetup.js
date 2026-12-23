import * as api from "./api";
import { nextControlNumber } from "./calc";
import { checkedPars, checkedParSave } from "./inventoryPars";
import { dividedBy, MEASURES, same, times, unitFactor } from "./prepSetup";
import { within } from "./useEdit";
import { plain } from "../components/PrepPlanning";

// Purchased items for the Items and pars page (Jeff 2026-12-22, step 4 of the new screens). One item is up to four
// records on the server: the item itself (name, area, suppliers), what one counted unit holds, what one of each
// supplier's packs holds, and its par. One Save sends the ones that changed, in the order they depend on each other.
// It reads the server again before each, so what already landed is never sent twice.
const PER = { qt: ["fl_oz", "32"], pt: ["fl_oz", "16"], cup: ["fl_oz", "8"], ct: ["each", "1"], dozen: ["each", "12"] };
const FAMILY = { lb: "w", oz: "w", g: "w", kg: "w", fl_oz: "v", gal: "v", ml: "v", l: "v", qt: "v", pt: "v", cup: "v", each: "c", ct: "c", dozen: "c" };
export const known = u => u === "fl oz" ? "fl_oz" : u;
export const SIZE_UNITS = ["lb", "oz", "gal", "qt", "fl_oz", "each"];
export const PACK_UNITS = [...SIZE_UNITS, "pt", "g", "kg", "ml", "l", "dozen"];
export const COUNT_UNITS = ["case", "box", "bag", "each", "lb", "gal", "bucket", "tub", "bottle", "can", "jug", "roll", "sleeve", "flat"];
const BASE = { w: "lb", v: "fl_oz", c: "each" }, FIXED = ["lb", "oz", "g", "kg", "fl_oz", "ml", "l", "gal", "each"];
export const sameKind = (a, b) => !!FAMILY[known(a)] && FAMILY[known(a)] === FAMILY[known(b)];
const cut = v => { const [i, f = ""] = plain(v).split("."); return f.length > 12 ? `${i}.${f.slice(0, 12)}` : plain(v); };   // the server keeps 12 decimals
// An amount in the unit this item is kept in, as exact text; null when they don't measure the same kind of thing, or it
// doesn't come out even in one of the catalog's odd units (a pint, a dozen).
export function toBase(quantity, unit, base) {
  const u = known(unit), b = known(base); if (!sameKind(u, b)) return null; if (u === b) return cut(quantity);
  const [step, per] = MEASURES[b]?.[u] ? [b, MEASURES[b][u]] : PER[u] || [u, "1"], held = times(quantity, per), [into, each] = PER[b] || [b, "1"];
  const inStep = step === into ? held : times(held, unitFactor(step, into)); return each === "1" ? cut(inStep) : dividedBy(cut(inStep), each);
}
// What this item is kept in. The first saved size fixes it for good, so until then it follows the unit that was picked.
export const baseFor = (item, setup, unit) => setup?.native || (item && FIXED.includes(known(item.baseUnit)) && sameKind(item.baseUnit, unit) ? known(item.baseUnit) : BASE[FAMILY[known(unit)]]);
export const packSize = v => v.packCount === "" || v.packCount == null || v.unitQty === "" || v.unitQty == null || !v.unitUOM ? null : times(v.packCount, v.unitQty);

export async function readItemSetup(rid) {
  const [units, pars] = await Promise.all([api.nativeUnitSetup(rid), api.inventoryPars(rid)]);
  if (!Array.isArray(units?.items) || !Array.isArray(units.profiles)) throw new Error("That answer wasn't complete. Refresh.");
  checkedPars(pars, rid);
  const by = Object.fromEntries(units.items.map(i => [i.code, { native: i.native_base_unit || null, countHash: i.countSource?.hash || null, countUnit: i.countSource?.unit || null, packs: Object.fromEntries((i.supplierProducts || []).map(s => [s.id, s.hash])), profiles: {}, par: null }]));
  for (const p of units.profiles) if (by[p.item_code]) by[p.item_code].profiles[p.profile_kind === "count" ? "count" : p.vendor_item_id] = { unit: p.source_unit, base: p.base_unit, size: plain(p.base_units_per_source_unit), stale: !!p.stale };
  for (const p of pars.items) if (by[p.code]) by[p.code].par = p;
  return { by, pars: pars.available };
}
export const parOf = s => s?.par?.review?.confirmed ? { quantity: plain(s.par.review.quantity), unit: s.par.review.source_unit, right: s.par.status === "confirmed" } : null;
export const countReady = s => !!s?.profiles.count && !s.profiles.count.stale;
export const packReady = (s, sku) => !!s?.profiles[sku.id] && !s.profiles[sku.id].stale;
// What still has to be filled in for an item, in the order it matters.
export function missing(item, s) {
  if (!item.active || !s) return item.active && item.needsReview ? ["look"] : [];   // no s: something that isn't bought by the case
  const out = []; if (!countReady(s)) out.push("count"); if (!parOf(s)?.right) out.push("par");
  if (!item.vendorSkus.some(v => v.available !== false)) out.push("supplier"); else if (item.vendorSkus.some(v => v.available !== false && !packReady(s, v))) out.push("pack");
  if (item.needsReview) out.push("look"); return out;
}
export const MISSING = { count: "How it's counted isn't set", par: "No par", supplier: "No supplier", pack: "A supplier's pack size isn't set", look: "Marked for a look" };

export const FIELDS = ["name", "storageArea", "countActive", "orderEnabled", "salesTracked", "active", "countUnit"], PACK = ["purchaseUnit", "packCount", "unitQty", "unitUOM"], SKU_FIELDS = ["purchaseUnit", "packCount", "unitQty", "unitUOM", "price", "available", "preferred"];
const WORD = { name: "the name", storageArea: "the storage area", countActive: "whether it's counted", orderEnabled: "whether it's ordered", salesTracked: "whether it's tracked in sales", active: "whether it's used here", countUnit: "what it's counted by", par: "the par", count: "how much one holds" };
const eq = (a, b) => { const e = v => v == null || v === "" ? null : v; const x = e(a), y = e(b); return x === y || (x !== null && y !== null && typeof x !== "boolean" && typeof y !== "boolean" && !Number.isNaN(Number(x)) && Number(x) === Number(y)); };
const whose = name => name.endsWith("s") ? `${name}'` : `${name}'s`;
const packText = v => `${plain(v.packCount)} x ${plain(v.unitQty)} ${v.unitUOM === "fl_oz" ? "fl oz" : v.unitUOM}`;
// The item with these changes on it, or null when it already has them. want: { fields, skus: { id: {changed} }, added: [sku], count: { size, measure },
// packs: [{ id, size, unit }] (said to be right as it stands), look: true (the mark is dealt with), par: text or null }.
export function withChanges(item, want) {
  let changed = false; const next = { ...item };
  for (const [k, v] of Object.entries(want.fields || {})) if (!eq(item[k], v)) { next[k] = v; changed = true; }
  // The catalog's own size for one counted unit follows the confirmed one when both are kept in the same unit.
  if (want.count && sameKind(item.baseUnit, want.count.measure)) { const size = toBase(want.count.size, want.count.measure, item.baseUnit); if (size && !same(item.basePerCountUnit, size)) { next.basePerCountUnit = size; changed = true; } }
  next.vendorSkus = item.vendorSkus.map(v => { const w = want.skus?.[v.id]; if (!w || !Object.keys(w).some(k => !eq(v[k], w[k]))) return v; changed = true; const n = { ...v, ...w };
    if (PACK.some(k => k in w && !eq(v[k], w[k]))) { n.basePerPurchaseUnit = packSize(n) ? toBase(packSize(n), n.unitUOM, item.baseUnit) : null; n.price = null; n.packDescription = packSize(n) ? packText(n) : ""; } return n; });
  for (const a of want.added || []) if (!next.vendorSkus.some(v => v.vendor === a.vendor && v.vendorSku === a.vendorSku)) { changed = true; next.vendorSkus.push({ ...a, packDescription: packText(a), basePerPurchaseUnit: toBase(packSize(a), a.unitUOM, item.baseUnit), price: a.price === "" ? null : a.price }); }
  const picked = Object.entries(want.skus || {}).find(([, w]) => w.preferred)?.[0], fresh = (want.added || []).find(a => a.preferred);
  if (picked || fresh) next.vendorSkus = next.vendorSkus.map(v => ({ ...v, preferred: picked ? v.id === picked : v.vendor === fresh.vendor && v.vendorSku === fresh.vendorSku }));
  if (want.look && item.needsReview) { next.needsReview = false; changed = true; }
  return changed ? next : null;
}
// What is what this save makes it is this save's own, landed without an answer.
export function itemClashes(was, now, want) {
  const out = [], w = was.item, n = now.item;
  for (const [k, v] of Object.entries(want.fields || {})) if (!eq(n[k], w[k]) && !eq(n[k], v)) out.push(WORD[k]);
  // A size or a par belongs to the unit it was typed for.
  if ((want.count || want.par !== undefined) && !eq(n.countUnit, w.countUnit) && !eq(n.countUnit, want.fields?.countUnit)) out.push(WORD.countUnit);
  for (const [id, s] of Object.entries(want.skus || {})) { const a = w.vendorSkus.find(x => x.id === id), b = n.vendorSkus.find(x => x.id === id), pack = PACK.some(k => k in s); if (!b || Object.keys(s).some(k => !eq(b[k], a[k]) && !eq(b[k], s[k])) || (!pack && "price" in s && PACK.some(k => !eq(b[k], a[k])))) out.push(`${whose(a.vendor)} line`); }
  // A line put on here that someone else put on too, with another pack or price.
  for (const a of want.added || []) { const same = v => v.vendor === a.vendor && v.vendorSku === a.vendorSku, b = n.vendorSkus.find(same); if (b && [...PACK, "price"].some(k => !eq(b[k], a[k]))) out.push(`${whose(a.vendor)} line`); }
  const at = (s, id) => s?.profiles[id], x = at(was.setup, "count"), y = at(now.setup, "count"), pa = parOf(was.setup), pb = parOf(now.setup), landed = (p, size, unit) => !!p && same(p.size, toBase(size, unit, p.base));
  if (want.count && !eq(x?.size, y?.size) && !landed(y, want.count.size, want.count.measure)) out.push(WORD.count);
  const packs = [...(want.packs || []), ...w.vendorSkus.filter(v => PACK.some(k => k in (want.skus?.[v.id] || {}))).map(v => ({ id: v.id, ...packGoal({ ...v, ...want.skus[v.id] }, want.skus[v.id], at(was.setup, v.id)) }))];
  for (const k of packs) { const a = at(was.setup, k.id), b = at(now.setup, k.id); if (!eq(a?.size, b?.size) && !(k.size && landed(b, k.size, k.unit))) out.push(`${whose(w.vendorSkus.find(v => v.id === k.id).vendor)} pack size`); }
  if (want.par !== undefined && (!eq(pa?.quantity, pb?.quantity) || (pa && pb && pa.unit !== pb.unit)) && !(eq(pb?.quantity, want.par) && (!pb || pb.unit === n.countUnit))) out.push(WORD.par);
  return [...new Set(out)];
}

// What a changed pack holds. The same numbers sold by the box instead of the case keep the size they were confirmed at.
const packGoal = (v, diff, had) => had && !had.stale && !["packCount", "unitQty", "unitUOM"].some(k => k in diff) ? { size: had.size, unit: had.base } : { size: packSize(v), unit: v.unitUOM };
const NOTE = "Set on the Items and pars page";
// store: { refresh() gives { items, revision }, save(items, revision) }. code is null for a new item (want.fields has its
// name). want is always measured from the item as it was opened, so pressing Save again sends the same thing and what
// already landed is found to be there. Returns { item, setup }; a failure carries what was saved so far, and made or
// sentAs once a new item may exist.
export async function saveItem(rid, { code, was, want, sentAs, prefix }, store, { onPart = () => {} } = {}) {
  const done = []; let part = "", at = code, sent = sentAs, now;
  const more = () => ({ done, part, ...(at ? { made: at } : {}), ...(sent ? { sentAs: sent } : {}) }), stop = (text, extra) => { throw Object.assign(new Error(text), more(), { part: "" }, extra); };
  const find = items => at ? items.find(i => i.itemCode === at) : sent && items.find(i => i.controlNumber === sent.controlNumber && i.name === sent.name);
  const read = async () => { let state, setup; try { state = await within(store.refresh()); setup = await within(readItemSetup(rid)); } catch (e) { throw Object.assign(e, more(), { part: "" }); } if (!state) stop("Couldn't read what's saved now."); return { state, setup, item: find(state.items) }; };
  const send = async (name, act) => { part = name; onPart(name); try { await within(act()); } catch (e) { throw Object.assign(e, more()); } if (!done.includes(name)) done.push(name); };
  now = await read();
  if (code && !now.item) stop("This item isn't in the list any more. Refresh.");
  if (was) { const hit = itemClashes(was, { item: now.item, setup: now.setup.by[code] }, want); if (hit.length) stop(`Someone else changed ${hit.join(" and ")} while this was open. Look at what's there now, and change it again if it still needs it.`, { stop: true }); }
  const twin = want.fields?.name && now.state.items.find(i => i !== now.item && i.name.trim().toLowerCase() === want.fields.name.toLowerCase());
  if (twin) stop(`${twin.name} is already on the list${twin.active ? "" : ", turned off"}.`, { stop: true });
  if (now.item) at = now.item.itemCode;
  // A new count unit or size makes the server ask for every pack size again (native_units.py _source_values). The ones
  // that were right when this item was opened are confirmed again at the size they had, never at what the label says.
  // One that someone else repacked meanwhile isn't: its old size may not be what it holds now.
  const right = was && want.count ? was.item.vendorSkus.filter(v => packReady(was.setup, v)) : [];
  const base = now.item || (() => { const b = baseFor(null, null, known(want.count.measure)); return { controlNumber: nextControlNumber(prefix, now.state.items), itemType: "portion", active: true, countActive: true, orderEnabled: true, salesTracked: false, par: "0", packCount: "", unitQty: "", unitUOM: b, portionSize: "", portionUOM: b === "lb" ? "oz" : b, baseUnit: b, basePerCountUnit: null, vendorSkus: [], needsReview: false, lastCounted: "" }; })();
  const next = withChanges(base, want);
  if (next) {
    if (!now.item) sent = { controlNumber: next.controlNumber, name: next.name };
    await send("the item", async () => { const r = await store.save(now.item ? now.state.items.map(i => i === now.item ? next : i) : [...now.state.items, next], now.state.revision);
      if (!r || r.ok === false || !Number.isSafeInteger(r.revision)) throw Object.assign(new Error(r?.errorMessage || "That save wasn't confirmed."), { told: !!r && r.ok === false && !r.maybeSaved }); });
    now = await read(); if (!now.item) stop("The item was saved but isn't in the list yet.");
    at = now.item.itemCode;
  }
  const profile = async (name, kind, sku, size, unit) => {
    const s = now.setup.by[at]; if (!s) stop("This isn't something that's bought, so it has no size or par.", { stop: true });
    const b = baseFor(now.item, s, unit), held = toBase(size, unit, b), had = s.profiles[sku || "count"];
    if (!held) stop(`${now.item.name} is kept in ${b === "fl_oz" ? "fl oz" : b}, so it can't be measured in ${unit}.`, { stop: true });
    if (had && !had.stale && had.base === b && same(had.size, held)) return;
    await send(name, async () => { const r = await api.saveNativeUnitProfile(rid, { item_code: at, profile_kind: kind, vendor_item_id: sku || null, base_unit: b, base_units_per_source_unit: held, expected_source_hash: sku ? s.packs[sku] : s.countHash, verified: true, note: NOTE }, crypto.randomUUID()); if (r?.profile?.item_code !== at) throw new Error("That save wasn't confirmed."); });
    const kept = await read(); now.setup = kept.setup;
  };
  if (want.count) await profile("how much one holds", "count", null, want.count.size, want.count.measure);
  for (const v of now.item.vendorSkus) {
    const name = `${whose(v.vendor)} pack size`, had = now.setup.by[at]?.profiles[v.id], fresh = (want.added || []).some(a => a.vendor === v.vendor && a.vendorSku === v.vendorSku);
    const said = want.packs?.find(k => k.id === v.id), diff = want.skus?.[v.id], goal = said || (fresh ? { size: packSize(v), unit: v.unitUOM } : diff && PACK.some(k => k in diff) ? packGoal(v, diff, was?.setup?.profiles[v.id]) : null);
    if (goal) { if (goal.size) await profile(name, "purchase", v.id, goal.size, goal.unit); }
    else if (had?.stale && right.some(o => o.id === v.id && PACK.every(k => eq(o[k], v[k])))) await profile(name, "purchase", v.id, had.size, had.base);
  }
  if (want.par !== undefined) {
    const row = now.setup.by[at]?.par, had = parOf(now.setup.by[at]), prior = row?.review || null, version = prior?.revision || 0;
    const body = want.par === null ? had && { action: "withdraw", coverage_note: NOTE, verified: true } : !(had?.right && same(had.quantity, want.par)) && { action: "confirm", quantity: want.par, unit_profile_id: row?.count_profile?.id, coverage_note: NOTE, verified: true };
    if (body) {
      if (body.action === "confirm" && !row?.count_profile) stop("Say how it's counted before setting a par.", { stop: true });
      await send("the par", async () => { const key = crypto.randomUUID(), r = await api.reviewInventoryPar(rid, at, body, version, key); checkedParSave(r, { key, code: at, version, body, profile: row.count_profile, prior }, rid); });
      now = await read();
    }
  }
  return { item: now.item, setup: now.setup, done };
}
