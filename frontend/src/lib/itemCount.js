import { locationTotal } from "./overviewDecimal";

// The item count (Jeff 2026-12-22, step 3 of the new screens): "purchased items, one storage area at a time." What is
// walked, what is still open and what is sent. The server adds up the areas and keeps the count; the sums here are only
// shown.
export const NO_AREA = "No area set";
export const boxOf = (code, area) => `${code}|${area || ""}`;
export const okQuantity = v => /^\d{0,9}(\.\d{0,4})?$/.test(v), okValue = v => /^\d{0,9}(\.\d{0,2})?$/.test(v);
// What was typed as the server takes it: "5." is 5, ".5" is 0.5, nothing typed is null.
export const clean = v => { const t = String(v ?? "").trim().replace(/\.$/, ""); return t === "" ? null : t.startsWith(".") ? `0${t}` : t; };

// The areas in walking order. Without a saved walk order for this item list, items go by the storage area on the item.
export function areasOf(scope, layout, items = []) {
  const members = new Set(scope.items.map(i => i.item_code));
  if (layout && layout.header.scope_id === scope.header.id) {
    const walk = layout.locations.map(l => ({ code: l.location_code, name: l.name, items: l.items.filter(c => members.has(c)) })).filter(l => l.items.length);
    if (walk.length) return { layoutId: layout.header.id, areas: walk };
  }
  const where = Object.fromEntries(items.map(i => [i.code, (i.storage_area || "").trim()])), areas = [];
  for (const i of scope.items) {
    const name = where[i.item_code] || NO_AREA; let area = areas.find(a => a.name.toLowerCase() === name.toLowerCase());
    if (!area) areas.push(area = { code: null, name, items: [] });
    area.items.push(i.item_code);
  }
  return { layoutId: null, areas: [...areas.filter(a => a.name !== NO_AREA), ...areas.filter(a => a.name === NO_AREA)] };
}

// The ways an item can be counted: its reviewed count units, then its own inventory unit.
export function unitsFor(item, profiles) {
  const own = profiles.filter(p => p.item_code === item.item_code && p.base_unit === item.base_unit && !p.stale).map(p => ({ unit: p.source_unit, per: String(p.base_units_per_source_unit) }));
  return own.some(u => u.unit === item.base_unit) ? own : [...own, { unit: item.base_unit, per: "1" }];
}

export function startCount({ scope, walk, profiles, recount = null, today }) {
  const old = Object.fromEntries((recount?.lines || []).map(l => [l.item_code, l])), qty = {}, units = {}, values = {}, notes = {};
  for (const i of scope.items) {
    // The unit it was counted in stays, also when the item wasn't finished. A saved unit with no size is matched to a known
    // one, or left for the manager to say; it never turns into another unit.
    const l = old[i.item_code], known = unitsFor(i, profiles), same = l && known.find(u => u.unit === l.counted_unit);
    units[i.item_code] = !l ? known[0] : l.base_units_per_counted_unit != null ? { unit: l.counted_unit, per: String(Number(l.base_units_per_counted_unit)) } : same || { unit: l.counted_unit, per: "" };
    // A value belongs to the amount it was given for. None on hand has none to carry.
    if (l?.inventory_value != null && Number(l.counted_quantity) > 0) { values[i.item_code] = String(l.inventory_value); if (l.note) notes[i.item_code] = l.note; }
  }
  for (const a of walk.areas) for (const code of a.items) {
    const v = !old[code] ? null : a.code ? old[code].locations?.find(q => q.location_code === a.code)?.counted_quantity : old[code].counted_quantity;
    if (v != null) qty[boxOf(code, a.code)] = String(Number(v));
  }
  return { date: recount?.header.count_date || today, timing: recount?.header.timing || "before_receipts", note: "", source: "", qty, units, values, notes, places: Object.fromEntries(scope.items.map(i => [i.item_code, boxesOf(walk, i.item_code)])) };
}

// A new amount or unit for an item: the value it had was for the old one, so it has to be given again.
const without = (map, code) => { const { [code]: gone, ...rest } = map || {}; return rest; };
export const countedElsewhere = (count, walk, code, area) => walk.areas.filter(a => a !== area && a.items.includes(code) && clean(count.qty[boxOf(code, a.code)]) != null);
// Another unit for an item that also has numbers in other areas: those were counted in the old one, so they are cleared,
// never read as the new unit. Gives the areas that have to be counted again.
export function otherUnit(count, walk, code, area, unit) {
  const again = countedElsewhere(count, walk, code, area), qty = { ...count.qty };
  again.forEach(a => { delete qty[boxOf(code, a.code)]; });
  return { change: recounted(count, code, { qty, units: { ...count.units, [code]: unit } }), again: again.map(a => a.name) };
}
export const recounted = (count, code, change) => ({ ...change, values: without(count.values, code), notes: without(count.notes, code) });

// What was typed before, put on the count as it is laid out now: an item keeps its numbers where its areas are still
// there, and an item typed with a number in an area that is gone has to be counted again. base: what the count starts on.
// whole: the same count picked up again, so a number that was cleared stays cleared.
export function carry(typed, base, scope, walk, whole = true) {
  const next = { ...base, note: typed.note || base.note, source: typed.source || base.source, qty: { ...base.qty }, units: { ...base.units }, values: { ...base.values }, notes: { ...base.notes } }, lost = [];
  for (const { item_code: code } of scope.items) {
    const mine = Object.entries(typed.qty || {}).filter(([k, v]) => k.startsWith(`${code}|`) && (whole || clean(v) != null)), boxes = boxesOf(walk, code);
    if (whole && typed.units?.[code]) next.units[code] = typed.units[code];
    // Picked up again, an item with every number cleared stays cleared: its saved numbers were in the unit it had then.
    if (!mine.length && !(whole && typed.places?.[code])) continue;
    // An item kept in one place then and one place now keeps its number, whatever that place is called.
    const moved = mine.length === 1 && boxes.length === 1 && typed.places?.[code]?.length === 1 ? [[boxes[0], mine[0][1]]] : mine;
    if (moved.some(([k, v]) => clean(v) != null && !boxes.includes(k))) { lost.push(code); continue; }
    boxes.forEach(b => { delete next.qty[b]; }); moved.filter(([k]) => boxes.includes(k)).forEach(([k, v]) => { next.qty[k] = v; });
    next.units[code] = typed.units?.[code] || base.units[code]; delete next.values[code]; delete next.notes[code];
    if (typed.values?.[code] != null) next.values[code] = typed.values[code]; if (typed.notes?.[code]) next.notes[code] = typed.notes[code];
  }
  return { count: next, lost };
}

export const boxesOf = (walk, code) => walk.areas.filter(a => a.items.includes(code)).map(a => boxOf(code, a.code));
// An item's total in the unit it was counted in; null until every place it is kept has a number.
export const totalOf = (walk, count, code) => locationTotal(boxesOf(walk, code).map(b => clean(count.qty[b]) ?? ""));
const zero = t => t != null && Number(t) === 0;
export const valueOf = (walk, count, code) => { const t = totalOf(walk, count, code); return t == null ? null : zero(t) ? "0" : clean(count.values[code]); };
export const unitReady = u => !!u?.unit?.trim() && Number(u.per) > 0;
export const doneIn = (area, count) => area.items.filter(c => clean(count.qty[boxOf(c, area.code)]) != null).length;
export function progress(scope, walk, count) {
  const counted = scope.items.filter(i => totalOf(walk, count, i.item_code) != null), valued = counted.filter(i => valueOf(walk, count, i.item_code) != null);
  return { total: scope.items.length, counted: counted.length, valued: valued.length, open: scope.items.filter(i => !counted.includes(i)), priced: counted.filter(i => !zero(totalOf(walk, count, i.item_code))),
    unsourced: counted.some(i => !zero(totalOf(walk, count, i.item_code)) && !count.notes?.[i.item_code]) };
}
const cents = v => { const [w, f = ""] = String(v).split("."); return Number(w) * 100 + Number(f.padEnd(2, "0")); };
export const moneyTotal = (scope, walk, count) => (scope.items.reduce((n, i) => { const v = valueOf(walk, count, i.item_code); return v == null ? n : n + cents(v); }, 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

// checked: the manager ticked that every amount, size and value was looked at. Only a line with both is confirmed.
export function countBody({ scope, walk, count, by, checked, recount = null }) {
  return { scope_id: scope.header.id, count_date: count.date, timing: count.timing, note: [`Counted by ${by}`, count.note.trim()].filter(Boolean).join(". "), corrects_snapshot_id: recount?.header.id || null,
    ...(walk.layoutId ? { layout_id: walk.layoutId } : {}), lines: scope.items.map(i => {
      const code = i.item_code, total = totalOf(walk, count, code), value = valueOf(walk, count, code), unit = count.units[code], source = count.notes?.[code] || count.source.trim() || (zero(total) ? "None on hand" : "");
      return { item_code: code, counted_quantity: walk.layoutId ? null : total, counted_unit: unit.unit.trim() || i.base_unit, base_units_per_counted_unit: unitReady(unit) ? clean(unit.per) : null, inventory_value: value,
        confirmed: checked && total != null && value != null && !!source, note: source,
        ...(walk.layoutId ? { locations: walk.areas.filter(a => a.items.includes(code)).map(a => ({ location_code: a.code, counted_quantity: clean(count.qty[boxOf(code, a.code)]) })) } : {}) };
    }) };
}

export const replacedIds = counts => new Set(counts.map(c => c.corrects_snapshot_id).filter(Boolean));
// Counts a closed food cost period or an item list change stands on: they can't be counted again until that is reopened.
export function lockedIds(closed, handoffs) {
  const ids = new Set(closed.filter(p => p.period_status === "closed").flatMap(p => [p.opening_snapshot_id, p.closing_snapshot_id]));
  handoffs.filter(b => b.active).forEach(b => { ids.add(b.old_closing_snapshot_id); ids.add(b.new_opening_snapshot_id); });
  return ids;
}

// A count that isn't saved yet, kept on this device as it is typed: one new count for each login and store, and one for
// each count being finished or counted again, for a day and a half.
const PREFIX = "jm.itemCount.v1|", MAX_AGE = 36 * 60 * 60 * 1000;
export function keptCount({ rid, owner, recountId = "new" }) {
  const key = owner ? `${PREFIX}${rid}|${owner}|${recountId}` : null, parse = raw => { try { const d = JSON.parse(raw); return d?.count && Date.now() - Number(d.savedAt) < MAX_AGE ? d : null; } catch { return null; } };
  const store = fn => { try { return key ? fn(window.localStorage) : null; } catch { return null; } };   // private mode: kept on the page only
  store(s => { for (let i = s.length - 1; i >= 0; i -= 1) { const k = s.key(i); if (k?.startsWith(PREFIX) && !parse(s.getItem(k))) s.removeItem(k); } });
  return { read: () => store(s => parse(s.getItem(key)))?.count || null, write: count => store(s => s.setItem(key, JSON.stringify({ savedAt: Date.now(), count }))), clear: () => store(s => s.removeItem(key)) };
}
