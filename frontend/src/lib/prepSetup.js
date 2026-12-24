import * as api from "./api";
import { within } from "./useEdit";
import { plain } from "../components/PrepPlanning";

// Prep items for the Setup pages (Jeff 2026-12-22, step 4 of the new screens). One prep item is four records on the
// server (backend/prep_mapping.py, prep_planning.py): its name, its containers, its batch size and ingredients, and its
// pars. Each names the exact version of the one before it, so a new container size leaves the batch and the pars waiting
// for a fresh save, and an item left halfway drops off the prep list. A save here therefore works out every record that
// has to follow and saves them in order. It reads the server again before each one, so what already landed is never sent
// twice: pressing Save again after a lost answer carries on from there.
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const TRACK_NAME = { daily: "Daily", bulk: "Bulk", salad: "Salad Bar" };
// What people measure in, for each unit the server keeps amounts in, and how many of that unit one is. Exact decimals.
export const MEASURES = { fl_oz: { qt: "32", gal: "128", fl_oz: "1" }, gal: { gal: "1", qt: "0.25", fl_oz: "0.0078125" }, lb: { lb: "1", oz: "0.0625" }, oz: { oz: "1", lb: "16" },
  g: { g: "1", kg: "1000" }, kg: { kg: "1", g: "0.001" }, ml: { ml: "1", l: "1000" }, l: { l: "1", ml: "0.001" }, each: { each: "1" } };
export const STANDARD = ["lb", "oz", "g", "kg", "fl_oz", "ml", "l", "gal", "each", "qt"];   // sizes that never change
export const unitName = u => u === "fl_oz" ? "fl oz" : u;
const okNumber = /^(\d+(\.\d{1,12})?|\.\d{1,12})$/;
export const isMoreThanZero = v => okNumber.test(String(v ?? "").trim()) && Number(v) > 0;
export const isZeroOrMore = v => okNumber.test(String(v ?? "").trim());
export const same = (a, b) => (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : Number(a) === Number(b);

// Exact decimal text, no floating point.
const parts = v => { const [i, f = ""] = plain(v).split("."); return { n: BigInt((i || "0") + f), s: f.length }; };
const join = (n, s) => { const t = n.toString().padStart(s + 1, "0"); return s ? `${t.slice(0, -s)}.${t.slice(-s)}`.replace(/\.?0+$/, "") : t; };
export const times = (a, b) => { const x = parts(a), y = parts(b); return join(x.n * y.n, x.s + y.s); };
// a / b, or null when it doesn't come out even within the server's 12 decimals.
export const dividedBy = (a, b) => { const x = parts(a), y = parts(b); if (y.n === 0n) return null; const top = x.n * 10n ** BigInt(12 + y.s), low = y.n * 10n ** BigInt(x.s); return top % low === 0n ? join(top / low, 12) : null; };
// One purchased unit in another, rounded the way the server checks it (12 decimals, half to even).
const SIZES = { lb: 4535923700000n, oz: 283495231250n, g: 10000000000n, kg: 10000000000000n, fl_oz: 295735295625n, gal: 37854117840000n, ml: 10000000000n, l: 10000000000000n, each: 10000000000n };
const KIND = { lb: "w", oz: "w", g: "w", kg: "w", fl_oz: "v", gal: "v", ml: "v", l: "v", each: "c" };
export const unitsLike = base => Object.keys(KIND).filter(u => KIND[u] === KIND[base]);
export function unitFactor(from, to) {
  if (!KIND[from] || KIND[from] !== KIND[to]) return null;
  const top = SIZES[from] * 10n ** 12n, low = SIZES[to]; let q = top / low; const r = (top % low) * 2n;
  if (r > low || (r === low && q % 2n === 1n)) q += 1n;
  return join(q, 12);
}
// An amount in the unit it reads best in: 512 fl oz is 16 qt.
export function measured(base, baseUnit) {
  const all = MEASURES[baseUnit] || { [baseUnit]: "1" }, big = { fl_oz: "qt", oz: "lb", g: "kg", ml: "l" }[baseUnit], unit = big && Number(base) >= Number(all[big]) ? big : baseUnit;
  const quantity = dividedBy(base, all[unit] || "1");
  return quantity ? { quantity, unit } : { quantity: plain(base), unit: baseUnit };
}
// "3 half pans", "1 bucket", "12 lb": a container is counted, a measure isn't.
export const many = (n, unit) => Number(n) === 1 || STANDARD.includes(unit) || !unit ? unitName(unit || "") : /(s|x|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`;
export const amountText = (base, baseUnit) => { const m = measured(base, baseUnit); return `${Number(Number(m.quantity).toFixed(3))} ${unitName(m.unit)}`; };

// Everything the page needs in one read. A par saved in a container that was resized since names the old size, which the
// setup read leaves out, so its history is read for its name.
export async function readPrepSetup(rid) {
  const [plan, setup] = await Promise.all([api.prepPlanning(rid), api.nativePrepSetup(rid)]);
  const store = { papa_leonis: "papa" }[rid] || rid;
  if (plan?.store_id !== store || !["products", "recipes", "unitProfiles", "plans"].every(k => Array.isArray(plan[k])) || !Array.isArray(setup?.rawItems)) throw new Error("That answer was for another store, or it wasn't complete. Refresh.");
  const known = new Map(plan.unitProfiles.map(u => [u.id, u])), lost = plan.plans.filter(p => !known.has(p.unit_profile_id));
  for (const h of await Promise.all(lost.map(p => api.nativePrepHistory(rid, p.product_id)))) for (const u of h.unitProfiles || []) if (!known.has(u.id)) known.set(u.id, u);
  return { ...plan, rawItems: setup.rawItems, sources: setup.legacySources || [], baseUnits: setup.baseUnits, known };
}

const lineOf = l => ({ kind: l.source_kind, code: l.source_kind === "raw" ? l.raw_item_code : l.source_snapshot.recipe.product_id, name: l.source_kind === "raw" ? l.source_snapshot.raw.name : l.source_snapshot.product.name, quantity: plain(l.quantity), unit: l.source_unit, evidence: l.evidence });
const planText = p => p && JSON.stringify([p.track, p.schedule, p.unit, ...[p.weekday, p.weekend, p.fixed].map(v => v == null ? null : Number(v)), [...(p.days || [])].sort(), (p.daily || []).map(Number)]);
const linesText = ls => JSON.stringify((ls || []).map(l => [l.kind, l.code, Number(l.quantity), l.unit]));

// One prep item as a person sees it. A rename starts a new version with no containers yet; the ones it had are still
// its own (old: true) until they are saved again.
export function itemOf(data, id) {
  const version = data.products.find(p => p.product_id === id); if (!version) return null;
  const at = v => data.unitProfiles.filter(u => u.product_version_id === v), units = {};
  for (const u of version.predecessor_id ? at(version.predecessor_id) : []) units[u.source_unit] = { factor: plain(u.base_units_per_source_unit), id: null, old: true };
  for (const u of at(version.id)) units[u.source_unit] = { factor: plain(u.base_units_per_source_unit), id: u.id };
  const recipe = data.recipes.find(r => r.product_id === id) || null, plan = data.plans.find(p => p.product_id === id) || null, planUnit = plan && data.known.get(plan.unit_profile_id);
  const pars = plan && { track: plan.track, schedule: plan.schedule, unit: planUnit?.source_unit || null, weekday: plain(plan.weekday_par), weekend: plain(plan.weekend_par), days: plan.recur_days || [], fixed: plan.fixed_quantity == null ? null : plain(plan.fixed_quantity), daily: plan.daily_pars ? plan.daily_pars.map(plain) : null };
  const batch = recipe && { base: plain(recipe.usable_base_yield), quantity: plain(recipe.entered_yield), unit: recipe.review_snapshot.outputProfile.source_unit };
  const each = batch && units.batch && oneBatch(batch), left = !!each && !same(each, units.batch.factor);   // a batch size saved halfway
  const stale = !!recipe && (recipe.reviewNeeded || recipe.product_version_id !== version.id), planStale = !!plan?.active && (plan.reviewNeeded || plan.recipe_version_id !== recipe?.id || units[pars.unit]?.id !== plan.unit_profile_id);
  return { id, version, name: version.name, base: version.base_unit, units, recipe, batch, lines: recipe ? recipe.review_snapshot.lines.map(lineOf) : [], plan, pars, on: !!plan?.active, why: [...whyLook(data, version, units, recipe), ...(left ? [`The container called batch holds ${amountText(units.batch.factor, version.base_unit)}, but a batch makes ${amountText(each, version.base_unit)}.`] : [])], look: stale || planStale || left,
    usedBy: data.recipes.filter(r => r.product_id !== id && r.review_snapshot.lines.some(l => l.source_kind === "prepared" && l.source_snapshot.recipe.product_id === id)).map(r => data.products.find(p => p.product_id === r.product_id)?.name).filter(Boolean) };
}
// Everything made with an item, directly or further up: none of it can go into the item itself.
export function madeWith(items, item, seen = new Set()) { for (const i of items) if (!seen.has(i.id) && i.lines.some(l => l.kind === "prepared" && l.code === item.id)) { seen.add(i.id); madeWith(items, i, seen); } return seen; }
export const prepItems = data => data.products.map(p => itemOf(data, p.product_id)).sort((a, b) => a.name.localeCompare(b.name));

// Why an item needs a look, in plain words. The server's own reasons don't say which ingredient, so each line's saved
// versions are compared with the ones in use now.
function whyLook(data, version, units, recipe) {
  if (!recipe) return []; const said = (recipe.reviewIssues || []).join(" "), out = [];
  for (const l of recipe.review_snapshot.lines) {
    if (l.source_kind === "raw") { const now = data.rawItems.find(r => r.code === l.raw_item_code), old = l.source_snapshot.raw.name; if (!now) out.push(`${old} isn't on the list of items any more.`); else if (now.name !== old) out.push(`${old} is called ${now.name} now.`); continue; }
    const id = l.source_snapshot.recipe.product_id, v = data.products.find(p => p.product_id === id), name = v?.name || l.source_snapshot.product.name, u = v && data.unitProfiles.find(p => p.product_version_id === v.id && p.source_unit === l.source_unit);
    if (u && !same(u.base_units_per_source_unit, l.factor)) out.push(`A ${l.source_unit} of ${name} holds ${amountText(plain(u.base_units_per_source_unit), v.base_unit)} now, not ${amountText(plain(l.factor), v.base_unit)}.`);
    else if (!u || u.id !== l.prepared_profile_id || data.recipes.find(r => r.product_id === id)?.id !== l.prepared_recipe_id) out.push(`${name} goes into it and was changed.`);
  }
  if (!out.length && /Purchased ingredient/.test(said)) out.push("Something bought that goes into it was repacked.");
  if (/Legacy source/.test(said)) out.push("The old recipe it was copied from was changed or removed.");
  if (!out.length && /ancestry/.test(said)) out.push("Something in one of its ingredients was changed.");
  return out;
}
export const lookText = item => item.why.join(" ") || "Its name, container or batch size was changed, and its pars weren't saved after.";
export function parText(p, mode = "window") {
  if (!p) return "No pars yet";
  const n = v => Number(Number(v).toFixed(3)), unit = many(p.schedule === "recurring" ? n(p.fixed) : 2, p.unit);
  if (p.schedule === "on_demand") return "Only when it's asked for";
  if (p.schedule === "recurring") return `${n(p.fixed)} ${unit} every ${p.days.map(d => DAYS[d]).join(", ")}`;
  if (p.track === "bulk" && mode === "daily" && p.daily) return `${p.daily.map((v, i) => `${DAYS[i]} ${n(v)}`).join(", ")} ${unit}`;
  const [a, b] = p.track === "bulk" ? ["Tuesday run", "Friday run"] : ["Weekday", "weekend"];
  return `${a} ${n(p.weekday)}, ${b} ${n(p.weekend)} ${unit}`;
}

const checks = { name: i => i.name, plan: i => i.on ? planText(i.pars) : "off", batch: i => i.batch && Number(i.batch.base), lines: i => linesText(i.lines) };
// Only what was touched here is saved. If someone else changed that same part meanwhile, theirs isn't written over. A part
// that is what this save makes it is this save's own, landed without an answer.
export function clashes(was, now, want) {
  const target = w => ({ name: w.name, plan: w.plan === "off" ? "off" : w.plan && planText(w.plan), batch: w.batch && Number(w.batch.base), lines: w.lines && linesText(w.lines) }), mine = target(want), out = [];
  for (const k of ["name", "batch", "lines", "plan"]) if (want[k] !== undefined && checks[k](now) !== checks[k](was) && mine[k] !== checks[k](now)) out.push({ name: "the name", batch: "the batch size", lines: "the ingredients", plan: "the pars" }[k]);
  for (const u of Object.keys(want.units || {})) { const a = was.units[u]?.factor ?? null, b = now.units[u]?.factor ?? null; if (!same(a, b) && !same(b, want.units[u])) out.push(`the ${u}`); }
  return out;
}

const NOTE = "Changed on the Prep items page";
const oneBatch = b => b.unit === "batch" ? dividedBy(b.base, b.quantity) : b.base;
const unitSave = (item, unit, factor, note) => ({ part: STANDARD.includes(unit) ? "its measures" : unit === "batch" ? "the batch size" : `the ${unit}`, what: "unit", body: { product_version_id: item.version.id, source_unit: unit, factor: plain(factor), predecessor_id: item.units[unit]?.id || null, note, verified: true } });
// The next record to save, or null when the server has everything. want: { name, base (a new item), units: {name: size},
// batch: {base, quantity, unit}, lines, plan ("off" takes it off its list), note }.
export function nextSave(data, item, want) {
  const note = want.note?.trim() || NOTE, version = item?.plan?.revision || 0;
  if (item?.on && want.plan === "off") return { part: "the pars", what: "plan", version, body: { action: "retire", note } };   // comes off first: that needs nothing else to be right
  const renamed = want.name && item && want.name.trim() !== item.name;
  if (!item) return { part: "the name", what: "product", body: { name: want.name.trim(), base_unit: want.base, note: NOTE, verified: true } };   // no typed note: a retry sends the same words
  // Containers still sitting on the version before this one are saved again first, or a second rename would lose them.
  const left = renamed && Object.keys(item.units).find(u => item.units[u].old);
  if (left) return unitSave(item, left, item.units[left].factor, note);
  if (renamed) return { part: "the name", what: "product", body: { product_id: item.id, predecessor_id: item.version.id, name: want.name.trim(), base_unit: item.base, note, verified: true } };
  if (want.plan === "off" && !Object.keys(want).some(k => !["plan", "note"].includes(k))) return null;
  // A unit called "batch" always means one batch, so it follows the batch size.
  const hasBatch = !!item.units.batch, batchMoved = want.batch && hasBatch, sizes = { ...want.units, ...(batchMoved ? { batch: want.batch.base } : {}) };
  // One that was left behind by a save nobody finished goes back to what a batch really makes.
  if (hasBatch && !want.batch && item.batch) { const each = oneBatch(item.batch); if (each && !same(each, item.units.batch.factor)) sizes.batch = each; }
  const size = u => sizes[u] ?? item.units[u]?.factor ?? MEASURES[item.base]?.[u] ?? null;
  // A batch keeps its real size when only the container it was written in is resized, so it is written in a plain measure then.
  let batch = want.batch ? (hasBatch ? { quantity: "1", unit: "batch" } : { quantity: plain(want.batch.quantity), unit: want.batch.unit }) : item.batch && { quantity: item.batch.quantity, unit: item.batch.unit };
  if (batch && !want.batch && !same(times(batch.quantity, size(batch.unit) || "0"), item.batch.base)) batch = measured(item.batch.base, item.base);
  const pars = want.plan === "off" ? null : want.plan || (item.on ? item.pars : null);
  const need = [...new Set([...Object.keys(sizes), ...Object.keys(item.units).filter(u => item.units[u].old), batch?.unit, pars?.unit].filter(Boolean))];
  for (const u of need) {
    const f = size(u), now = item.units[u]; if (f == null) throw new Error(`Say how much a ${u} holds first.`);
    if (!now?.id || !same(now.factor, f)) return unitSave(item, u, f, note);
  }
  const lines = want.lines || item.lines, output = batch && item.units[batch.unit];
  if (batch && (!item.recipe || item.recipe.reviewNeeded || item.recipe.product_version_id !== item.version.id || item.recipe.output_profile_id !== output.id || !same(item.recipe.entered_yield, batch.quantity) || linesText(lines) !== linesText(item.lines))) {
    if (!lines.length) throw new Error("Add at least one ingredient first.");
    const legacy = item.recipe?.review_snapshot.legacy, source = legacy && data.sources.find(s => s.sourceType === legacy.source_type && s.sourceId === legacy.source_id);
    return { part: "the batch size and ingredients", what: "recipe", body: { product_version_id: item.version.id, output_profile_id: output.id, entered_yield: batch.quantity, predecessor_id: item.recipe?.id || null, method: item.recipe?.method || "See the store's recipe card.", note, lines: lines.map(l => sendLine(data, l)), legacy: source ? { source_type: source.sourceType, source_id: source.sourceId, expected_source_hash: source.hash } : null } };
  }
  if (!pars) return null;
  if (!item.recipe) throw new Error("Set the batch size first.");
  const unit = item.units[pars.unit], fresh = item.on && item.plan.recipe_version_id === item.recipe.id && item.plan.unit_profile_id === unit.id && !item.plan.reviewNeeded && planText(item.pars) === planText(pars);
  return fresh ? null : { part: "the pars", what: "plan", version, body: { action: "save", recipe_version_id: item.recipe.id, unit_profile_id: unit.id, track: pars.track, schedule: pars.schedule, weekday_par: plain(pars.weekday || "0"), weekend_par: plain(pars.weekend || "0"),
    recur_days: pars.schedule === "recurring" ? [...pars.days].sort() : [], fixed_quantity: pars.schedule === "recurring" ? plain(pars.fixed) : null, daily_pars: pars.track === "bulk" && pars.schedule === "daily" && pars.daily ? pars.daily.map(plain) : null, note, verified: true } };
}
function sendLine(data, l) {
  const row = { source_kind: l.kind, raw_item_code: null, prepared_recipe_id: null, prepared_profile_id: null, quantity: plain(l.quantity), source_unit: l.unit, evidence: l.evidence?.trim() || "Entered on the Prep items page" };
  if (l.kind === "raw") {
    const raw = data.rawItems.find(r => r.code === l.code), factor = raw?.base_unit && unitFactor(l.unit, raw.base_unit);
    if (!factor) throw new Error(raw?.base_unit ? `${l.name} is kept in ${unitName(raw.base_unit)}, so it can't be measured in ${unitName(l.unit)}.` : `Set how ${l.name} is counted first, under Items and pars.`);
    return { ...row, raw_item_code: l.code, factor };
  }
  const from = itemOf(data, l.code), unit = from?.units[l.unit];
  if (!from?.recipe || from.recipe.reviewNeeded || !unit?.id) throw new Error(`${from?.name || l.name} goes into this and needs a look first.`);
  return { ...row, prepared_recipe_id: from.recipe.id, prepared_profile_id: unit.id, factor: unit.factor };
}

const send = {
  product: async (rid, s, key) => (await api.saveNativePrepProduct(rid, s.body, key))?.product,
  unit: async (rid, s, key) => (await api.saveNativePrepProfile(rid, s.body, key))?.profile,
  recipe: async (rid, s, key) => { const p = await api.previewNativePrepRecipe(rid, s.body); if (!p?.reviewHash || p.review?.product?.id !== s.body.product_version_id) throw new Error("That answer was for another item. Refresh."); return (await api.saveNativePrepRecipe(rid, { recipe: s.body, expected_review_hash: p.reviewHash, reviewed: true }, key))?.recipe; },
  plan: async (rid, s, key, item) => (await api.savePrepPlan(rid, item.id, s.body, s.version, key))?.plan,
};
// Saves everything the change needs, in order. was: the item as it stood when the change was started (null for a new one).
// newKey: a new item's own request key, so trying again finds the one already made instead of making a second.
export async function savePrepItem(rid, { id, was, want, newKey }, { onPart = () => {} } = {}) {
  let at = id; const done = [];
  for (let n = 0; n < 60; n += 1) {
    let data; try { data = await within(readPrepSetup(rid)); } catch (e) { throw Object.assign(e, { done }); }
    const item = at ? itemOf(data, at) : null;
    if (at && !item) throw Object.assign(new Error("This item isn't in the list any more. Refresh."), { done });
    if (item && was) { const hit = clashes(was, item, want); if (hit.length) throw Object.assign(new Error(`Someone else changed ${hit.join(" and ")} while this was open. Look at what's there now, and change it again if it still needs it.`), { done, stop: true }); }
    let step; try { step = nextSave(data, item, want); } catch (e) { throw Object.assign(e, { done }); }
    if (!step) return { data, item, done };
    onPart(step.part, done);
    try {
      const row = await within(send[step.what](rid, step, step.what === "product" && !item ? newKey : crypto.randomUUID(), item));
      if (!row?.id) throw new Error("That save wasn't confirmed.");
      if (!at) at = row.product_id;
    } catch (e) { throw Object.assign(e, { done, part: step.part, made: at }); }
    if (!done.includes(step.part)) done.push(step.part);
  }
  throw Object.assign(new Error("This is taking too many steps. Refresh and look at what was saved."), { done });
}
