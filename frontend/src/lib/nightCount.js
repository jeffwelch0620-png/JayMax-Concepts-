import { countStamp, lineUnit, remembered } from "./zoneCount";
import { countNight } from "./countDraft";
import { hasUnit, matchSheet, sheetColumn } from "./bulkCountSheet";
import { locationTotal } from "./overviewDecimal";

// The new nightly count (Jeff 2026-12-21), without the screen: which lines and boxes there are, in
// walking order, when a number gets a second look, and what is sent. The server does the math that is
// saved. The sums here are only for the second look.

export const REASONS = { not_found: "Couldn't find it", not_reached: "Couldn't get to it", not_carried: "Not carried here", no_container: "Its container isn't listed" };
export const FRACTIONS = [["0.25", "¼"], ["0.5", "½"], ["0.75", "¾"]];
export const NO_PLACE = "No place set";
const FRACTION_TEXT = Object.fromEntries(FRACTIONS);

const AREA_NAMES = { "SAUCES & DRESSINGS": "Sauces", "VEGETABLES & ONIONS": "Vegetables", "PASTA (cooked)": "Pasta", "OTHER MEATS": "Other meats", MEATS: "Meats", SEASONING: "Seasoning" };
const areaName = section => section.pieces && section.title.startsWith("STEAKS") ? "Steaks and chops" : AREA_NAMES[section.title] || section.title;
export const boxKey = (id, zone) => `${id}|${zone}`;

// Pounds and quarts take a decimal point; pans and buckets take a quarter, half or three quarters;
// pieces, portions and bags are whole.
export function unitKeys(unit) {
  if (/^(lb|lbs|oz|fl oz|qt|pt|gal|cup|g|kg)$/i.test(String(unit || "").trim())) return "decimal";
  return /\b(each|portion|piece|bag|shaker)s?\b/i.test(unit || "") ? "whole" : "fraction";
}

// The container a box starts on, only when it is known: the paper's own for that column (the backup's bucket,
// the line's pan), one a closer picked for that place on this tablet before, or pieces when that is all there is.
// Otherwise it starts on none and the closer picks. It never falls back to the first unit in the list: on
// Dec 21 that saved line pans of ranch, onion and pork as full buckets.
export function startContainer(profiles, preferred = [], used = "") {
  const paper = preferred.map(name => profiles.find(u => hasUnit([u], [name]))).find(Boolean);
  if (paper) return paper.id;
  if (used && profiles.some(u => u.id === used)) return used;
  return profiles.length === 1 && /^(each|piece|portion)s?$/i.test(String(profiles[0].source_unit).trim()) ? profiles[0].id : "";
}

// One line per item: { id, versionId, name, baseUnit, sheet (its paper line or null), profiles, boxes }.
// One row per item in each area; an item kept in two walking zones has a row in both. On the Bulk
// sheet an area is a paper section and one row holds all of the item's boxes. 
export function buildCount({ code, flow, setup }) {
  const byFlow = !!(setup.tracks && flow), layout = setup.zoneLayout;
  const products = byFlow ? setup.products.filter(p => setup.tracks[p.product_id] === flow) : setup.products;
  const columns = layout.zones.map(z => sheetColumn(z.name));
  const paper = !!code && (!byFlow || flow === "bulk") && columns.includes("backup") && columns.includes("line");
  const matched = paper ? matchSheet(code, products) : { sections: [], others: products };
  const placed = [...matched.sections.flatMap(s => s.items.filter(i => i.product).map(i => [i.product, i, areaName(s)])), ...matched.others.map(p => [p, null, paper ? "Other items" : null])];
  const label = (zone, sheet) => ({ backup: "Backup", line: sheet?.pieces ? "Walk-in and line" : "On the line", held: "Held at Rudd's" })[sheetColumn(zone.name)] || zone.name;
  const lines = placed.map(([p, sheet, area]) => {
    const profiles = setup.profiles.filter(u => u.product_version_id === p.id), zones = layout.zones.filter(z => z.product_ids.includes(p.product_id));
    return { id: p.product_id, versionId: p.id, name: sheet?.name || p.name, baseUnit: p.base_unit || "", sheet, profiles, area: zones.length ? area : NO_PLACE,
      boxes: zones.map(z => { const column = sheetColumn(z.name), used = sheet ? "" : remembered(p.product_id, z.zone_code);
        return { key: boxKey(p.product_id, z.zone_code), id: p.product_id, zone: z.zone_code, area: area || z.name, column, label: label(z, sheet),
          start: startContainer(profiles, column === "line" ? sheet?.panUnits : column ? sheet?.bulkUnits : [], used) }; }) };
  });
  const rows = [];
  const add = (area, line, boxes) => { const row = rows.find(r => r.area === area && r.line === line); if (row) row.boxes.push(...boxes); else rows.push({ area, line, boxes: [...boxes] }); };
  if (paper) lines.forEach(l => add(l.area, l, l.boxes));
  else {
    layout.zones.forEach(z => z.product_ids.forEach(id => { const l = lines.find(x => x.id === id); if (l) add(z.name, l, l.boxes.filter(b => b.zone === z.zone_code)); }));
    lines.filter(l => !l.boxes.length).forEach(l => add(NO_PLACE, l, []));
  }
  return { lines, rows, areas: [...new Set(rows.map(r => r.area))], layoutId: layout.header.id, track: byFlow ? flow : null };
}

// Only the items a saved count names as not counted, for counting them the next morning.
export function missedSetup(setup, event) {
  const ids = new Set((event.review_snapshot?.not_counted || []).map(x => x.product_id));
  return { ...setup, products: setup.products.filter(p => ids.has(p.product_id)),
    zoneLayout: setup.zoneLayout && { ...setup.zoneLayout, zones: setup.zoneLayout.zones.map(z => ({ ...z, product_ids: z.product_ids.filter(id => ids.has(id)) })) } };
}

// entries: { values: { boxKey: "2" }, fracs: { boxKey: "0.5" }, units: { boxKey: profileId }, cant: { id: reason } }
export const filled = (entries, key) => (entries.values[key] ?? "") !== "" || !!entries.fracs[key];
// The typed amount as an exact decimal string; null while the box is empty.
export function amount(entries, key) {
  if (!filled(entries, key)) return null;
  const typed = (entries.values[key] || "0").replace(/\.$/, "") || "0";
  return entries.fracs[key] ? locationTotal([typed, entries.fracs[key]]) : typed;
}
export function amountText(entries, key) {
  const typed = entries.values[key] ?? "", frac = FRACTION_TEXT[entries.fracs[key]] || "";
  return frac && typed === "0" ? frac : `${typed}${frac}`;
}
export const unitOf = (line, entries, box) => line.profiles.find(u => u.id === (entries.units[box.key] || box.start)) || null;
// A box is answered once it has both a container and a number.
export const answered = (line, entries, box) => filled(entries, box.key) && !!unitOf(line, entries, box);
export function lineState(line, entries) {
  if (entries.cant[line.id]) return "cant";
  return line.boxes.length && line.boxes.every(b => answered(line, entries, b)) ? "counted" : "open";
}

// Under half or over double the last count. With no last count there is nothing to compare.
export const needsCheck = (value, last) => last > 0 && (value < last / 2 || value > last * 2);
// More than double par, even with no earlier count.
export const overPar = (value, par) => par > 0 && value > par * 2;

export function baseTotal(line, entries) {
  return line.boxes.reduce((sum, b) => sum + Number(amount(entries, b.key)) * Number(unitOf(line, entries, b)?.base_units_per_source_unit), 0);
}

// What to ask about a line, or null. Each question has an id that carries the answer it was asked
// about, so changing the number or the unit asks again and confirming it does not.
export function question(line, entries, setup, ok = {}, box = null) {
  if (entries.cant[line.id]) return null;
  for (const b of line.boxes) {
    if ((box && b !== box) || b.column !== "line" || !filled(entries, b.key)) continue;
    const unit = unitOf(line, entries, b);
    // Full buckets on the line are possible but rare: a pan count typed as buckets is ten times too big.
    if (!unit || Number(amount(entries, b.key)) === 0 || !line.sheet || !hasUnit([unit], line.sheet.bulkUnits) || hasUnit([unit], line.sheet.panUnits)) continue;
    const id = `${b.key}|unit|${unit.id}`;
    if (!ok[id]) return { id, kind: "unit", box: b, unit: unit.source_unit };
  }
  if (lineState(line, entries) !== "counted") return null;
  const total = baseTotal(line, entries), last = Number(setup.lastCounts?.[line.id]?.base_quantity), par = Number(setup.pars?.[line.id]);
  const id = `${line.id}|amount|${total}`;
  if (!Number.isFinite(total) || ok[id]) return null;
  if (needsCheck(total, last)) return { id, kind: "last", total, compare: last };
  return overPar(total, par) ? { id, kind: "par", total, compare: par } : null;
}

// Whether a part was already saved tonight, from when the server's last count of it was taken. A count from
// earlier in the day (before 3 PM), or the late save of the night before, is not tonight's; when the server
// doesn't say when it was taken, it isn't called saved either.
const EVENING = "15";
export function savedTonight(setup, count, timezone, now) {
  const night = countNight(timezone, now);
  return count.lines.some(l => {
    const at = new Date(String(setup.lastCounts?.[l.id]?.performed_at || "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
    if (Number.isNaN(at.getTime()) || at > now || countNight(timezone, at) !== night) return false;
    const taken = countStamp(timezone, at);
    return taken.business_date !== night || taken.performed_at.slice(11, 13) >= EVENING;
  });
}

export function toBody({ count, entries, timezone, now, by, extras = {} }) {
  const { oldest = {}, low = {}, thrown = "", notes = "", what = "Nightly count" } = extras;
  const states = count.lines.map(l => [l, lineState(l, entries)]);
  const not_counted = states.filter(([, s]) => s === "cant").map(([l]) => ({ product_version_id: l.versionId, reason: entries.cant[l.id] }));
  const note = [`${what} by ${by}`, thrown.trim() && `Thrown out: ${thrown.trim()}`, notes.trim() && `Notes: ${notes.trim()}`].filter(Boolean).join(" · ");
  return { ...countStamp(timezone, now), calendar_date_confirmed: true, note, complete_scope_confirmed: true, zone_layout_id: count.layoutId, ...(count.track ? { track: count.track } : {}),
    lines: states.filter(([, s]) => s === "counted").map(([l]) => {
      const unit = lineUnit(l.profiles, l.boxes.map(b => unitOf(l, entries, b).id));
      const extra = [oldest[l.id]?.trim() && `oldest made ${oldest[l.id].trim()}`, low[l.id] && "low before the next delivery"].filter(Boolean);
      return { product_version_id: l.versionId, profile_id: unit.profile_id, evidence: `${what}: ${by}${extra.length ? ` (${extra.join("; ")})` : ""}`,
        zones: l.boxes.map(b => ({ zone_code: b.zone, quantity: amount(entries, b.key), ...(unit.perZone ? { profile_id: unitOf(l, entries, b).id } : {}) })) };
    }), ...(not_counted.length ? { not_counted } : {}) };
}
