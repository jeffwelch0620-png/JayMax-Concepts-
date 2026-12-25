import { countStamp, lineUnit, remembered } from "./zoneCount";
import { countNight } from "./countDraft";
import { COOLER, areaKey, hasUnit, isStorage, matchSheet, sheetColumn } from "./bulkCountSheet";
import { baseText } from "./countChecks";
import { locationTotal } from "./overviewDecimal";

// The nightly count (Jeff 2026-12-21), without the screen: which lines and boxes there are, in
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

// The stop on the walk a count area belongs to. Before a store's areas are renamed, its bulk backup and its walk-in
// are the same cooler, so they are one stop.
export const stopName = zone => ["backup", "walk in", areaKey(COOLER)].includes(areaKey(zone.name)) ? COOLER : zone.name;

// The whole night in walking order (Jeff 2026-12-23: "Bulk and Daily can go on same pages, they just can point to
// different places in the count"). One line per item: { id, versionId, name, baseUnit, flow, group, sheet (its paper
// line or null), profiles, boxes }, and one row per item at each stop, so an item kept in the cooler and on the line is
// met twice and added up. At a stop the paper's items come first, in the paper's sections, then the rest, list by list.
// flows: which prep lists this counts; [null] counts everything as one, for a server that has no lists yet.
export function buildCount({ code, flows = [null], setup }) {
  const byFlow = !!setup.tracks && flows[0] !== null, layout = setup.zoneLayout, flowOf = p => byFlow ? setup.tracks[p.product_id] : null;
  const products = byFlow ? setup.products.filter(p => flows.includes(flowOf(p))) : setup.products, columns = layout.zones.map(z => sheetColumn(z.name));
  const bulk = byFlow ? products.filter(p => flowOf(p) === "bulk") : products, paper = !!code && layout.zones.some(z => stopName(z) === COOLER) && columns.includes("line");
  const { sections } = paper ? matchSheet(code, bulk) : { sections: [] }, listed = sections.flatMap(s => s.items.filter(i => i.product).map(i => [i.product, i, areaName(s)])), known = new Set(listed.map(([p]) => p.product_id));
  // Two areas can share a stop (Backup and Walk-in, before they're renamed); then each keeps its own name.
  const label = (zone, sheet, zones) => { const stop = stopName(zone); if (zones.filter(z => stopName(z) === stop).length > 1) return zone.name;
    return sheetColumn(zone.name) !== "line" ? stop : sheet?.pieces && zones.length === 1 ? "Walk-in and line" : "On the line"; };
  const rest = products.filter(p => !known.has(p.product_id)), several = new Set(rest.map(flowOf)).size > 1;
  const others = (byFlow ? flows : [null]).flatMap(f => rest.filter(p => flowOf(p) === f)).map(p => [p, null, flowOf(p) === "daily" ? "Daily prep" : listed.length ? "Other items" : several ? "Bulk prep" : ""]);
  const lines = [...listed, ...others].map(([p, sheet, group]) => {
    const profiles = setup.profiles.filter(u => u.product_version_id === p.id), zones = layout.zones.filter(z => z.product_ids.includes(p.product_id));
    return { id: p.product_id, versionId: p.id, name: sheet?.name || p.name, baseUnit: p.base_unit || "", flow: flowOf(p), group, sheet, profiles,
      boxes: zones.map(z => { const column = sheetColumn(z.name), stored = isStorage(z.name);
        // The paper names a container for the line and for storage; anywhere else, and for items off the paper, the one last picked here.
        const paperUnits = !sheet ? [] : column === "line" ? sheet.panUnits : stored ? sheet.bulkUnits || sheet.panUnits : [], own = !!paperUnits?.length;
        return { key: boxKey(p.product_id, z.zone_code), id: p.product_id, zone: z.zone_code, area: stopName(z), column, label: label(z, sheet, zones), own,
          start: startContainer(profiles, paperUnits || [], own ? "" : remembered(p.product_id, z.zone_code)) }; }) };
  });
  const areas = [...new Set(layout.zones.map(stopName))].filter(a => lines.some(l => l.boxes.some(b => b.area === a)));
  // The paper's items keep the paper's order; the others follow the order set for the area, list by list.
  const rows = areas.flatMap(area => {
    const placed = layout.zones.filter(z => stopName(z) === area).flatMap(z => z.product_ids), here = lines.flatMap(line => { const boxes = line.boxes.filter(b => b.area === area); return boxes.length ? [{ area, line, boxes }] : []; });
    return [...here.filter(r => r.line.sheet), ...here.filter(r => !r.line.sheet).sort((a, b) => flows.indexOf(a.line.flow) - flows.indexOf(b.line.flow) || placed.indexOf(a.line.id) - placed.indexOf(b.line.id))];
  });
  const homeless = lines.filter(l => !l.boxes.length);
  return { lines, rows: [...rows, ...homeless.map(line => ({ area: NO_PLACE, line, boxes: [] }))], areas: homeless.length ? [...areas, NO_PLACE] : areas, layoutId: layout.header.id, flows: byFlow ? flows.filter(f => lines.some(l => l.flow === f)) : [null] };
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

// More than there could be: over the last count plus what was made or delivered since, by more than 5% (counts are rounded
// to a quarter pan). The server works the most out, and again at save (backend/prep_count_checks.py). It says nothing for an
// item it can't know, and then there is nothing to compare.
export const overPossible = (value, most) => !!most && value > Number(most.most) * 1.05 + 1e-6;
// More than double par, even with no earlier count.
export const overPar = (value, par) => par > 0 && value > par * 2;

// "42 lb": every place added up, for the review. "" when it can't be worked out.
export function totalText(line, entries) {
  const n = baseTotal(line, entries);
  return !Number.isFinite(n) || !line.baseUnit ? "" : baseText(n, line.baseUnit);
}
export function baseTotal(line, entries) {
  return line.boxes.reduce((sum, b) => sum + Number(amount(entries, b.key)) * Number(unitOf(line, entries, b)?.base_units_per_source_unit), 0);
}

// Every question the numbers on a line raise, answered or not, in the order they are asked. Each has an id that carries
// the answer it was asked about, so changing the number or the unit asks again and confirming it does not.
export function questions(line, entries, setup, box = null) {
  if (entries.cant[line.id]) return [];
  const asked = [];
  for (const b of line.boxes) {
    if ((box && b !== box) || b.column !== "line" || !filled(entries, b.key)) continue;
    const unit = unitOf(line, entries, b);
    // Full buckets on the line are possible but rare: a pan count typed as buckets is ten times too big.
    if (!unit || Number(amount(entries, b.key)) === 0 || !line.sheet || !hasUnit([unit], line.sheet.bulkUnits) || hasUnit([unit], line.sheet.panUnits)) continue;
    asked.push({ id: `${b.key}|unit|${unit.id}`, kind: "unit", box: b, unit: unit.source_unit });
  }
  if (lineState(line, entries) !== "counted") return asked;
  const total = baseTotal(line, entries), most = setup.possible?.[line.id], par = Number(setup.pars?.[line.id]), id = kind => `${line.id}|${kind}|${total}`;
  if (!Number.isFinite(total)) return asked;
  if (overPossible(total, most)) asked.push({ id: id("possible"), kind: "possible", total, compare: Number(most.most), last: Number(most.last), added: Number(most.added), night: most.last_night });
  else if (overPar(total, par)) asked.push({ id: id("par"), kind: "par", total, compare: par });
  return asked;
}
// The next one to ask, or null.
export const question = (line, entries, setup, ok = {}, box = null) => questions(line, entries, setup, box).find(q => !ok[q.id]) || null;

// An answer, kept with what was asked: what's possible and par can change before the save, and the closer didn't see those.
// right, or for more than possible also delivery_missing: it's right, and a delivery isn't in the app.
export const answerTo = (q, answer = "right") => ({ asked: q.kind, answer, ...(q.kind === "unit" ? { zone_code: q.box.zone, source_unit: q.unit } : { compared_with: String(Math.round(q.compare * 1e4) / 1e4) }) });
const KINDS = ["unit", "possible", "par"];
export const keptAnswers = map => Object.fromEntries(Object.entries(map || {}).filter(([k, v]) => v && typeof v === "object" && KINDS.includes(v.asked) && k.split("|").includes(v.asked)));
// The answers about the numbers being sent, for the server to keep on the count. One about an earlier number stays behind.
const answersFor = (line, entries, ok) => [...line.boxes.filter(b => Number(amount(entries, b.key)) !== 0).map(b => `${b.key}|unit|${unitOf(line, entries, b)?.id}`),
  ...["possible", "par"].map(kind => `${line.id}|${kind}|${baseTotal(line, entries)}`)].filter(id => ok[id]?.asked).map(id => ({ product_version_id: line.versionId, ...ok[id] }));

// Whether a part was already saved tonight, from when the server's last count of it was taken. A count from
// earlier in the day (before 3 PM), or the late save of the night before, is not tonight's; when the server
// doesn't say when it was taken, it isn't called saved either.
const EVENING = "15";
export function savedTonight(setup, lines, timezone, now) {
  const night = countNight(timezone, now);
  return lines.some(l => {
    const at = new Date(String(setup.lastCounts?.[l.id]?.performed_at || "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
    if (Number.isNaN(at.getTime()) || at > now || countNight(timezone, at) !== night) return false;
    const taken = countStamp(timezone, at);
    return taken.business_date !== night || taken.performed_at.slice(11, 13) >= EVENING;
  });
}

// When each of the lists saved by one tap was counted: a second apart, because the server keeps one count per store per
// second, never after the tap, and all on the same date, or the next morning would find only one of them.
export function saveTimes(n, timezone, tap) {
  const back = by => Array.from({ length: n }, (_, i) => new Date(tap.getTime() - (n - 1 - i + by) * 1000)), dates = all => new Set(all.map(at => countStamp(timezone, at).business_date)).size, times = back(0);
  return dates(times) > 1 ? back(n) : times;
}

// One prep list's part of the night. Each is saved as its own count, because each prep sheet reads its own.
export function toBody({ count, flow = null, entries, timezone, now, by, extras = {} }) {
  const { oldest = {}, low = {}, thrown = "", notes = "", what = "Nightly count", setup = {}, ok = {} } = extras;
  const states = count.lines.filter(l => l.flow === flow).map(l => [l, lineState(l, entries)]);
  const not_counted = states.filter(([, s]) => s === "cant").map(([l]) => ({ product_version_id: l.versionId, reason: entries.cant[l.id] }));
  // An older server refuses a count with anything it doesn't know, so answers go only to one that keeps them.
  const answers = setup.keepsAnswers ? states.filter(([, s]) => s === "counted").flatMap(([l]) => answersFor(l, entries, ok)) : [];
  const note = [`${what} by ${by}`, thrown.trim() && `Thrown out: ${thrown.trim()}`, notes.trim() && `Notes: ${notes.trim()}`].filter(Boolean).join(" · ");
  return { ...countStamp(timezone, now), calendar_date_confirmed: true, note, complete_scope_confirmed: true, zone_layout_id: count.layoutId, ...(flow ? { track: flow } : {}),
    lines: states.filter(([, s]) => s === "counted").map(([l]) => {
      const unit = lineUnit(l.profiles, l.boxes.map(b => unitOf(l, entries, b).id));
      const extra = [oldest[l.id]?.trim() && `oldest made ${oldest[l.id].trim()}`, low[l.id] && "low before the next delivery"].filter(Boolean);
      return { product_version_id: l.versionId, profile_id: unit.profile_id, evidence: `${what}: ${by}${extra.length ? ` (${extra.join("; ")})` : ""}`,
        zones: l.boxes.map(b => ({ zone_code: b.zone, quantity: amount(entries, b.key), ...(unit.perZone ? { profile_id: unitOf(l, entries, b).id } : {}) })) };
    }), ...(not_counted.length ? { not_counted } : {}), ...(answers.length ? { answers } : {}) };
}
