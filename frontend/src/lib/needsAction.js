import { prepTrackLabel } from "./prepTracks";
import { decimalText, overviewDecimal } from "./overviewDecimal";

// What a manager has to deal with today, from the reads the Managers page already makes: Bulk to check in,
// items the closer couldn't count, a part of the count nobody saved, and prep that came up short.
export const REASON_TEXT = { not_found: "couldn't be found", not_reached: "couldn't be reached", not_carried: "marked as not carried here" };
export const partName = track => prepTrackLabel(track).replace(/ Prep$/, "");
const has = (row, ...codes) => (row.exceptions || []).some(e => codes.includes(e.code));
const lastComment = row => [...(row.comments || [])].reverse().find(c => /short|comment|note/i.test(c.source) && c.text)?.text || "";

export function shortLines(progress) {
  const run = progress?.bulk_run, dated = progress?.dated?.items || [];
  const bulk = run?.run_day === false ? [] : [...(run?.own?.lines || []), ...(run?.copy?.lines || [])];
  return [...dated.filter(i => has(i, "finished_short", "shortage_reported")), ...bulk.filter(l => has(l, "made_short"))].map(l => ({ name: l.name, short: l.short || null, comment: lastComment(l) }));
}

// Kinds in the order they show. night: the count status read; supply: the Bulk supply read; progress: { track: prep progress read }.
export function needsAction({ night, supply, progress = {} }) {
  const items = [];
  for (const r of supply?.requests || []) if (r.store_id === supply.store_id && r.status === "sent") {
    const sent = r.lines.filter(l => Number(l.sent_base_quantity) > 0).length;
    items.push({ id: `receive:${r.id}`, kind: "receive", title: "Bulk is on its way", detail: `${sent} ${sent === 1 ? "item" : "items"} for ${r.run_date}. Check in what arrives.`, action: { type: "receive", request: r.id } });
  }
  for (const f of night?.flows || []) {
    const missed = f.count?.not_counted || [];
    if (missed.length) items.push({ id: `not_counted:${f.track}`, kind: "not_counted", title: missed.length === 1 ? `${missed[0].name} wasn't counted` : `${missed.length} ${partName(f.track)} items weren't counted`,
      detail: `${missed.map(m => `${m.name} ${REASON_TEXT[m.reason] || "wasn't counted"}`).join("; ")}. Check before prep.`, action: { type: "prep", track: f.track, sub: "count" } });
  }
  for (const f of night?.flows || []) if (f.status === "missing" && f.items_in_scope !== 0)
    items.push({ id: `flow_missing:${f.track}`, kind: "flow_missing", title: `${partName(f.track)} wasn't counted last night`, detail: "Today's prep for it can't be worked out from last night.", action: { type: "prep", track: f.track, sub: "count" } });
  for (const [track, p] of Object.entries(progress)) {
    const short = shortLines(p);
    if (short.length) items.push({ id: `short:${track}`, kind: "short", title: short.length === 1 ? `${short[0].name} came up short` : `${short.length} ${partName(track)} items came up short`,
      detail: short.map(s => `${s.name}${s.comment ? `: ${s.comment}` : ""}`).join("; "), action: { type: "prep", track } });
  }
  return items;
}

const DONE = ["finished", "finished_short", "made", "made_short", "nothing_needed", "sent", "accepted"];
// How far today's prep is on one flow, or null when there is no list for it.
export function prepDone(progress) {
  const run = progress?.bulk_run?.run_day === false ? null : progress?.bulk_run, bulk = run?.copy?.lines?.length ? run.copy.lines : run?.own?.lines?.length ? run.own.lines : null;
  const lines = bulk || (progress?.dated?.items?.length ? progress.dated.items : null);
  return lines ? { done: lines.filter(l => DONE.includes(l.state)).length, total: lines.length, left: lines.filter(l => !DONE.includes(l.state)).map(l => l.name) } : null;
}

// Receiving is typed in the item's own container (1.5 buckets) when the sent amount is a tidy number of them,
// else in the base unit. The amount sent to the server is an exact decimal, never a rounded one.
const SCALE = 10n ** 12n;
export function receiveUnit(l) {
  const n = Number(l.sent_base_quantity) / Number(l.factor), tidy = Number(l.factor) > 0 && !!l.source_unit && Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
  return tidy ? { unit: l.source_unit, factor: String(l.factor), sent: String(Math.round(n * 100) / 100), step: Number(l.factor) === 1 ? 1 : 0.5 } : { unit: l.base_unit, factor: "1", sent: String(Number(l.sent_base_quantity)), step: 1 };
}
export function receivedBase(l, typed) {
  const u = receiveUnit(l);
  if (Number(typed) === Number(u.sent)) return String(l.sent_base_quantity);   // exactly what was sent
  const product = overviewDecimal(typed) * overviewDecimal(u.factor);
  if (product % SCALE !== 0n) throw new Error(`${l.name}: enter a simpler amount.`);
  if (product / SCALE > overviewDecimal(String(l.sent_base_quantity))) throw new Error(`${l.name}: more than was sent. Ask the Bulk kitchen to check what it sent.`);
  return decimalText(product / SCALE);
}
