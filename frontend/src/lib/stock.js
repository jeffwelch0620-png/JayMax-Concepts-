import { asDate, short } from "./prepList";

// Stock and batches (Jeff 2026-12-22, step 3 of the new screens). On hand is the last count, with what was made or came
// in since shown beside it. The two are not added up: a batch can be recorded after a count that already has it.
const RECENT = 14;
export const canonicalTime = at => { const t = asDate(at).getTime(); return Number.isNaN(t) ? 0 : t; };
export const amountIn = (base, u) => u && Number(u.factor) > 0 ? `${short(Number(base) / Number(u.factor))} ${u.unit}` : `${short(base)}${u?.base ? ` ${u.base}` : ""}`;
export const batchText = e => { const s = e?.review_snapshot; return s?.batch?.output_quantity != null ? `${short(s.batch.output_quantity)} ${s.outputUnit || ""}`.trim() : s?.usableBaseOutput != null ? `${short(s.usableBaseOutput)} ${e.base_unit}` : "an amount"; };

// The container an item was last counted in, so its amounts read the way the kitchen counts them.
export function unitsOf(setup) {
  const units = {}, counts = (setup.events || []).filter(e => e.purpose === "count" && e.kind !== "void").sort((a, b) => canonicalTime(b.performed_at) - canonicalTime(a.performed_at));
  for (const e of counts) for (const l of e.review_snapshot?.lines || []) if (!units[l.product_id]) {
    const u = setup.profiles.find(p => p.id === l.profile_id);
    if (u && Number(l.factor) > 0) units[l.product_id] = { unit: u.source_unit, factor: l.factor };
  }
  for (const p of setup.products) {
    const own = setup.profiles.find(u => u.product_version_id === p.id);
    units[p.product_id] = { ...(units[p.product_id] || (own ? { unit: own.source_unit, factor: own.base_units_per_source_unit } : {})), base: p.base_unit };
  }
  return units;
}

// held: this store's Bulk still at the Bulk kitchen and what it received from there (notReceived.js). It has its own place
// beside the count, so 2 buckets counted and 1 made, not received never read as 3.
const arrived = r => { const e = r.events?.find(x => x.action === "accept"); return canonicalTime(e?.arrived_at || e?.created_at); };
export function stockRows(setup, events, requests = [], store = null, held = null) {
  const units = unitsOf(setup);
  // An item on no prep flow is never counted here: another store's Bulk item that this kitchen only makes, or one not planned yet.
  return setup.products.filter(p => !setup.tracks || setup.tracks[p.product_id]).map(p => {
    const id = p.product_id, last = setup.lastCounts?.[id] || null, from = last ? canonicalTime(last.performed_at) : 0, u = units[id];
    const made = last ? events.filter(e => e.product_id === id && e.kind !== "void" && canonicalTime(e.performed_at) > from).reduce((n, e) => n + Number(e.review_snapshot?.usableBaseOutput || 0), 0) : 0;
    const came = last ? requests.filter(r => r.store_id === store && r.status === "accepted" && arrived(r) > from)
      .flatMap(r => r.lines).filter(l => l.product_id === id).reduce((n, l) => n + Number(l.accepted_base_quantity || 0), 0)
      + (held?.recent || []).filter(m => m.product_id === id && m.action === "received" && canonicalTime(m.performed_at) > from).reduce((n, m) => n + Number(m.base_quantity), 0) : 0;
    const lots = (held?.lots || []).filter(l => l.product_id === id), there = lots.reduce((n, l) => n + Number(l.movable_base_quantity) + Number(l.waiting_base_quantity), 0);
    return { id, name: p.name, track: setup.tracks?.[id] || null, counted: last && amountIn(last.base_quantity, u), at: last?.performed_at || null,
      made: made > 0 ? amountIn(made, u) : null, came: came > 0 ? amountIn(came, u) : null, there: there > 0 ? amountIn(there, u) : null, past: lots.some(l => l.past_date), par: setup.pars?.[id] != null ? amountIn(setup.pars[id], u) : null };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// What was made, newest day first. all: every record there is, else the last two weeks.
export function madeDays(events, products, today, all = false) {
  const from = new Date(Date.parse(`${today}T12:00:00Z`) - RECENT * 86400000).toISOString().slice(0, 10), names = Object.fromEntries(products.map(p => [p.product_id, p.name]));
  const shown = events.filter(e => all || e.business_date >= from).sort((a, b) => canonicalTime(b.performed_at) - canonicalTime(a.performed_at)), days = [...new Set(shown.map(e => e.business_date))].sort().reverse();
  return { older: events.length - shown.length, days: days.map(day => ({ day, made: shown.filter(e => e.business_date === day).map(e => ({ event: e, name: names[e.product_id] || e.review_snapshot?.product?.name || "An item no longer on the list" })) })) };
}

const places = (n, d) => { const t = n.toFixed(d); return t.includes(".") ? t.replace(/\.?0+$/, "") : t; };
export const weighed = event => (event.review_snapshot?.batch?.inputs || []).some(x => x.measurement_basis === "measured");
// How a recorded amount can be corrected: on the recipe it was made with while that is still current, else on the item's
// recipe as it is now. Null when neither is ready: the server takes no amount on a recipe that waits for a review.
export function fixWith(event, recipes) {
  const batch = event.review_snapshot?.batch, ready = recipes.filter(r => r.product_id === event.product_id && !r.reviewNeeded);
  if (!batch || !(Number(event.review_snapshot.usableBaseOutput) > 0)) return null;
  if (ready.some(r => r.id === event.recipe_version_id)) return { recipe: ready.find(r => r.id === event.recipe_version_id), same: true };
  const now = ready.find(r => r.lines.every(l => l.source_kind === "raw") && Number(r.usable_base_yield) > 0 && Number(r.entered_yield) > 0);
  return now ? { recipe: now, same: false } : null;
}
// Why the amount can't be corrected, when it can't.
export function noFix(event, recipes) {
  const now = recipes.find(r => r.product_id === event.product_id);
  return now && !now.reviewNeeded && event.review_snapshot?.batch ? "The recipe changed after this was recorded and now uses another prep item, so the amount can't be corrected here. An owner can do it under Setup, Items and pars."
    : "This item's recipe is waiting for a review, so the amount can't be corrected yet. An owner reviews it under Setup, Items and pars.";
}
// The batch with another amount made, typed in the unit it was recorded in. Ingredients worked out from the recipe move
// with it. Weighed ones stay as they were, and so do the batches they were weighed for.
export function fixedBatch(event, recipes, amount) {
  const way = fixWith(event, recipes), batch = event.review_snapshot?.batch;
  if (!way) return null;
  if (way.same) {
    const ratio = Number(amount) / Number(batch.output_quantity), move = v => places(Number(v) * ratio, 6);
    return { ...batch, output_quantity: String(amount), planned_batches: weighed(event) ? batch.planned_batches : places(Number(batch.planned_batches) * ratio, 4),
      inputs: batch.inputs.map(x => x.measurement_basis === "recipe_estimate" ? { ...x, quantity: move(x.quantity), included_loss_quantity: x.included_loss_quantity == null ? null : move(x.included_loss_quantity), evidence: "Recipe amount for the corrected amount made" } : x) };
  }
  const r = way.recipe, base = Number(amount) * Number(event.review_snapshot.usableBaseOutput) / Number(batch.output_quantity), batches = base / Number(r.usable_base_yield);
  return { ...batch, recipe_version_id: r.id, planned_batches: places(batches, 4), output_quantity: places(batches * Number(r.entered_yield), 6),
    inputs: r.lines.map(l => ({ recipe_line_id: l.id, quantity: places(Number(l.entered_quantity) * batches, 6), source_unit: l.source_unit, factor: l.factor, measurement_basis: "recipe_estimate", source_batch_id: null, included_loss_quantity: null, loss_evidence: null, evidence: "Recipe amount for the corrected amount made" })) };
}
// Why a batch can't be changed yet, in plain words: what still holds some of it, and where that is taken back. The
// server's answer covers everything made from this batch too, so only what took from this one counts.
export function heldBecause(review, event, products = []) {
  const bins = review.containers.filter(c => c.fill?.source_batch_id === event.id && !c.voided), held = bins.some(c => Number(c.allocated) > 0), fromBins = new Set(bins.flatMap(c => c.waste_history || []).map(w => w.event?.id)), waste = review.wasteHistory.filter(w => w.source_batch_id === event.id && w.current && w.kind !== "void");
  const binned = waste.some(w => fromBins.has(w.id)), wasted = waste.some(w => !fromBins.has(w.id));
  const runs = review.batchHistory || [], now = b => !runs.some(x => x.root_id === b.root_id && x.revision > b.revision), used = runs.filter(b => b.kind !== "void" && now(b) && b.id !== event.id && (review.preparedInputHistory || []).some(m => m.event_id === b.id && m.source_batch_id === event.id && m.side === "apply"));
  const why = [held ? "Some of it is in containers. Empty or take those back under Prep, More prep, Containers." : null, binned ? "Some of it was thrown out of a container. Take that back under Prep, More prep, Containers." : null, wasted ? "Some of it was recorded as waste. An owner takes that back under Setup, Items and pars." : null,
    used.length ? `It was used to make ${[...new Set(used.map(b => products.find(p => p.product_id === b.product_id)?.name || "another item"))].join(" and ")}. Take that back on this page first.` : null].filter(Boolean);
  if (/corrected or voided/i.test(review.gate.reason)) return "Someone already changed this one. Refresh to see it as it is now.";
  return `This can't be changed yet. ${why.length ? why.join(" ") : "Something recorded later used some of it, and that has to be taken back first."}`;
}
export const onAList = (review, event) => (review?.taskLinks || []).some(t => t.batch_root_id === event.root_id);
