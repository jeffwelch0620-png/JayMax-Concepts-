import { RESTAURANTS } from "./calc";
import { checkText } from "./countChecks";
import { prepTrackLabel } from "./prepTracks";
import { decimalText, overviewDecimal } from "./overviewDecimal";

// What a manager has to deal with today, from the reads the Managers page already makes: Bulk to check in,
// items the closer couldn't count, numbers that look wrong, a Bulk request older than its count, a part of the count nobody saved, Bulk nobody sent for, prep with no list
// or with a problem, cook reports to accept, and prep that came up short.
export const REASON_TEXT = { not_found: "couldn't be found", not_reached: "couldn't be reached", not_carried: "marked as not carried here", no_container: "couldn't be counted because its container isn't set up in the app" };
export const partName = track => prepTrackLabel(track).replace(/ Prep$/, "");
const storeName = id => RESTAURANTS.find(r => r.id === id || (id === "papa" && r.id === "papa_leonis"))?.short || id;
const has = (row, ...codes) => (row.exceptions || []).some(e => codes.includes(e.code));
const lastComment = row => [...(row.comments || [])].reverse().find(c => /short|comment|note/i.test(c.source) && c.text)?.text || "";

// A prep read can answer and still say that a part of it isn't available; that counts as not read.
export const partFailed = progress => [progress?.dated, progress?.bulk_run].find(p => p?.available === false)?.message || null;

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
  // This store's stock still at the Bulk kitchen on day 7 or later (backend/bulk_not_received.py).
  const past = (supply?.made_not_received?.lots || []).filter(l => l.past_date);
  if (past.length) items.push({ id: "past_date", kind: "past_date", title: past.length === 1 ? `${past[0].name} at the Bulk kitchen is past its date` : `${past.length} of your items at the Bulk kitchen are past their date`,
    detail: `${past.length === 1 ? "It's" : `${past.map(l => l.name).join(", ")} are`} yours, made and not received. Have ${past.length === 1 ? "it" : "them"} thrown out and record it${past.some(l => Number(l.waiting_base_quantity) > 0) ? "; check in what was sent first" : ""}.`, action: { type: "held" } });
  for (const f of night?.flows || []) {
    const missed = f.count?.not_counted || [];
    if (missed.length) items.push({ id: `not_counted:${f.track}`, kind: "not_counted", title: missed.length === 1 ? `${missed[0].name} wasn't counted` : `${missed.length} ${partName(f.track)} items weren't counted`,
      detail: `${missed.map(m => `${m.name} ${REASON_TEXT[m.reason] || "wasn't counted"}`).join("; ")}. Check before prep.`, action: f.count.event_id ? { type: "count_missed", event: f.count.event_id, track: f.track, sub: "count" } : { type: "prep", track: f.track, sub: "count" } });
  }
  // Odd numbers on the count (backend/prep_count_checks.py), whatever the closer answered. Correcting the count takes one off;
  // only an owner has the screen for that. A count of the whole store is on every flow and is said once.
  const said = new Set(), next = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const live = night?.night ? (supply?.requests || []).find(r => r.store_id === supply.store_id && r.kind === "scheduled" && r.status === "requested" && r.run_date === next(night.night)) : null;
  for (const f of night?.flows || []) {
    const odd = said.has(f.count?.event_id) ? [] : f.count?.checks || [], whole = !!f.count?.whole_store, n = new Set(odd.map(c => c.product_id || c.name)).size;
    if (f.count?.event_id) said.add(f.count.event_id);
    // A request already sent was worked out from this number, and doesn't change when the count is corrected.
    const asked = new Set(odd.filter(c => live?.lines.some(l => l.product_id === c.product_id && Number(l.counted_base_quantity) === Number(c.counted))).map(c => c.product_id)).size;
    if (n) items.push({ id: `odd_number:${f.track}`, kind: "odd_number", title: n === 1 ? `Check last night's number for ${odd[0].name}` : `Check last night's numbers for ${n} ${whole ? "" : `${partName(f.track)} `}items`,
      detail: `${odd.map(checkText).join(" ")} Have someone look before prep. An owner can correct the count in More setup.${asked ? ` Your Bulk request already went to ${storeName(live.maker_store_id)} with ${n === 1 ? "this number" : asked === n ? "these numbers" : `${asked} of these numbers`}. If ${asked === 1 && n === 1 ? "it's" : "one is"} wrong, cancel that request and send it again after the count is corrected.` : ""}`, action: { type: "prep", track: f.track, sub: "count" } });
  }
  // The count was corrected or added to after its request went out.
  const newest = (night?.flows || []).find(f => f.track === "bulk")?.count?.event_id;
  if (live && newest && live.count_event_id && live.count_event_id !== newest) items.push({ id: "request_old", kind: "request_old", title: "The Bulk count changed after your request was sent",
    detail: `${storeName(live.maker_store_id)} still has the amounts from before. To send the new ones, cancel the request and send it again.`, action: { type: "prep", track: "bulk" } });
  for (const f of night?.flows || []) if (f.status === "missing" && f.items_in_scope !== 0)
    items.push({ id: `flow_missing:${f.track}`, kind: "flow_missing", title: `${partName(f.track)} wasn't counted last night`, detail: "Today's prep for it can't be worked out from last night.", action: { type: "prep", track: f.track, sub: "count" } });
  const known = new Set((night?.flows || []).flatMap(f => (f.count?.not_counted || []).map(m => m.name))), uncounted = t => (night?.flows || []).some(f => f.track === t && f.status === "missing" && f.items_in_scope !== 0);
  const run = progress.bulk?.bulk_run, bulk = action => ({ type: "prep", track: "bulk", ...action });
  if (run?.run_day) {
    if (run.copy && !run.copy.message && has(run.copy, "not_requested")) items.push({ id: "not_requested", kind: "not_requested", title: `Your Bulk count hasn't been sent to ${storeName(run.copy.maker_store_id)}`, detail: "They can't record what they make for you until it's sent.", action: bulk() });
    for (const c of run.made_for || []) if (c.message || has(c, "not_requested")) items.push({ id: `waiting_request:${c.store_id}`, kind: "waiting_request", title: `${storeName(c.store_id)} hasn't sent its Bulk count`, detail: c.message || "What you make for them can't be recorded until they send it.", action: bulk({ sub: "sheet" }) });
    // Said once: the count that is missing already has its own line above.
    for (const c of [run.own, run.copy]) if (c?.message && !uncounted("bulk")) items.push({ id: `blocked:${c.store_id || "own"}`, kind: "blocked", title: "Bulk amounts can't be worked out", detail: c.message, action: bulk() });
  }
  const dated = Object.entries(progress).filter(([, p]) => p?.dated?.available !== false);
  // Bulk made from the Bulk sheet, or on a day with no run, has no dated list to wait for; nor does a part with nothing planned,
  // or one the count doesn't cover yet (Salad Bar): its list is worked out from a count nobody is asked for.
  const listed = ([track]) => track !== "bulk" && (!night?.flows?.length || night.flows.some(f => f.track === track && f.items_in_scope !== 0));
  const names = tracks => { const all = tracks.map(([t]) => partName(t)); return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}` : all[0]; };
  const noList = dated.filter(e => listed(e) && has(e[1].dated || {}, "no_plan")), held = dated.filter(([, p]) => has(p.dated || {}, "not_released"));
  if (noList.length) items.push({ id: "no_list", kind: "no_list", title: `No prep list yet for ${names(noList)}`, detail: "Make today's list so the kitchen can see it.", action: { type: "prep", track: noList[0][0] } });
  if (held.length) items.push({ id: "not_released", kind: "not_released", title: `The ${names(held)} list isn't released`, detail: "The kitchen can't see it until you release it.", action: { type: "prep", track: held[0][0], ...(held[0][0] === "bulk" ? { sub: "list" } : {}) } });
  for (const [track, p] of Object.entries(progress)) {
    const rows = [...(p?.dated?.items || []), ...(track === "bulk" && run?.run_day ? run.own?.lines || [] : [])];
    const wait = rows.filter(r => has(r, "waiting_acceptance"));
    if (wait.length) items.push({ id: `accept:${track}`, kind: "accept", title: `Cook reports to accept for ${partName(track)}`, detail: `${wait.map(r => r.name).join(", ")}.`, action: { type: "prep", track, sub: "accept" } });
    // Another store's item this kitchen has to fix before it can be signed off.
    const theirs = track === "bulk" && run?.run_day ? (run.made_for || []).flatMap(c => (c.lines || []).map(l => ({ ...l, name: `${l.name} for ${storeName(c.store_id)}`, other: true }))) : [];
    const look = [...rows, ...theirs].filter(r => has(r, "plan_issue", "review_required") && !known.has(r.name) && (r.other || !(track === "bulk" && (uncounted("bulk") || run?.own?.message))));
    if (look.length) items.push({ id: `check:${track}`, kind: "check", title: look.length === 1 ? `${look[0].name} needs a look` : `${look.length} ${partName(track)} items need a look`,
      detail: look.map(r => `${r.name}: ${r.exceptions.find(e => ["plan_issue", "review_required"].includes(e.code)).text}`).join("; "), action: { type: "prep", track, ...(track === "bulk" && run?.own ? { sub: "sheet" } : {}) } });
  }
  for (const [track, p] of Object.entries(progress)) {
    const short = shortLines(p);
    if (short.length) items.push({ id: `short:${track}`, kind: "short", title: short.length === 1 ? `${short[0].name} came up short` : `${short.length} ${partName(track)} items came up short`,
      detail: short.map(s => `${s.name}${s.comment ? `: ${s.comment}` : ""}`).join("; "), action: { type: "prep", track } });
  }
  return items;
}

const nothingAsked = l => l.requested && Number(l.requested.base_quantity) === 0;
const DONE = ["finished", "finished_short", "made", "made_short", "nothing_needed", "sent", "accepted"];
// How far today's prep is on one flow, or null when there is no list for it.
export function prepDone(progress) {
  const run = progress?.bulk_run?.run_day === false ? null : progress?.bulk_run;
  // A kitchen that makes Bulk for another store isn't done until that store's part is made too.
  const theirs = (run?.made_for || []).flatMap(c => (c.lines || []).map(l => ({ ...l, name: `${l.name} for ${storeName(c.store_id)}` })));
  const all = run?.copy?.lines?.length ? run.copy.lines : [...(run?.own?.lines || []), ...theirs], bulk = all.length ? all : null;
  const isDone = l => DONE.includes(l.state) || nothingAsked(l);
  // An item made on set days is on the dated list only, so it counts beside the run's lines, never twice.
  const onRun = new Set(all.map(l => l.product_id).filter(Boolean)), dated = (progress?.dated?.items || []).filter(i => !onRun.has(i.product_id));
  const lines = bulk ? [...bulk, ...dated] : dated.length ? dated : null;
  return lines ? { done: lines.filter(isDone).length, total: lines.length, left: lines.filter(l => !isDone(l)).map(l => l.name) } : null;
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
