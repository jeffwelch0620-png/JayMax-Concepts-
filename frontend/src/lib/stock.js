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

export function stockRows(setup, events, requests = [], store = null) {
  const units = unitsOf(setup);
  return setup.products.map(p => {
    const id = p.product_id, last = setup.lastCounts?.[id] || null, from = last ? canonicalTime(last.performed_at) : 0, u = units[id];
    const made = last ? events.filter(e => e.product_id === id && e.kind !== "void" && canonicalTime(e.performed_at) > from).reduce((n, e) => n + Number(e.review_snapshot?.usableBaseOutput || 0), 0) : 0;
    const came = last ? requests.filter(r => r.store_id === store && r.status === "accepted" && canonicalTime(r.events?.find(e => e.action === "accept")?.created_at) > from)
      .flatMap(r => r.lines).filter(l => l.product_id === id).reduce((n, l) => n + Number(l.accepted_base_quantity || 0), 0) : 0;
    return { id, name: p.name, track: setup.tracks?.[id] || null, counted: last && amountIn(last.base_quantity, u), at: last?.performed_at || null,
      made: made > 0 ? amountIn(made, u) : null, came: came > 0 ? amountIn(came, u) : null, par: setup.pars?.[id] != null ? amountIn(setup.pars[id], u) : null };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// What was made, newest day first. all: every record there is, else the last two weeks.
export function madeDays(events, products, today, all = false) {
  const from = new Date(Date.parse(`${today}T12:00:00Z`) - RECENT * 86400000).toISOString().slice(0, 10), names = Object.fromEntries(products.map(p => [p.product_id, p.name]));
  const shown = events.filter(e => all || e.business_date >= from).sort((a, b) => canonicalTime(b.performed_at) - canonicalTime(a.performed_at)), days = [...new Set(shown.map(e => e.business_date))].sort().reverse();
  return { older: events.length - shown.length, days: days.map(day => ({ day, made: shown.filter(e => e.business_date === day).map(e => ({ event: e, name: names[e.product_id] || e.review_snapshot?.product?.name || "An item no longer on the list" })) })) };
}

const places = (n, d) => { const t = n.toFixed(d); return t.includes(".") ? t.replace(/\.?0+$/, "") : t; };
// A recorded batch with another amount made. Ingredients that were worked out from the recipe move with it; ones that
// were weighed stay as they were. Null when its recipe has changed since, because the server then won't take it.
export function fixedBatch(event, recipes, amount) {
  const batch = event.review_snapshot?.batch, recipe = recipes.find(r => r.id === event.recipe_version_id);
  if (!batch || !recipe || recipe.reviewNeeded) return null;
  const ratio = Number(amount) / Number(batch.output_quantity), move = v => places(Number(v) * ratio, 6);
  return { ...batch, output_quantity: String(amount), planned_batches: places(Number(batch.planned_batches) * ratio, 4),
    inputs: batch.inputs.map(x => x.measurement_basis === "recipe_estimate" ? { ...x, quantity: move(x.quantity), included_loss_quantity: x.included_loss_quantity == null ? null : move(x.included_loss_quantity) } : x) };
}
export const weighed = event => (event.review_snapshot?.batch?.inputs || []).some(x => x.measurement_basis === "measured");
// Why a batch can't be changed yet, in plain words: something recorded later used some of it.
export function heldBecause(review) {
  const inBins = review.containers.filter(c => !c.voided).length, wasted = review.wasteHistory.filter(w => w.current && w.kind !== "void").length;
  const why = [inBins ? "some of it was put in containers" : null, wasted ? "some of it was recorded as waste" : null].filter(Boolean);
  return why.length ? `This can't be changed yet, because ${why.join(" and ")}. Take that back first, then come back here.` : /corrected or voided/i.test(review.gate.reason) ? "Someone already changed this one. Refresh to see it as it is now."
    : /opening stock/i.test(review.gate.reason) ? "This is starting stock, not a batch, so it's changed where starting stock is set." : "This can't be changed yet, because another batch used some of it. Take that one back first, then come back here.";
}
