import { RESTAURANTS } from "./calc";
import { baseText, checkText } from "./countChecks";
import { REASON_TEXT, partFailed, partName } from "./needsAction";
import { asDate } from "./prepList";

// How one store's day went, for the Daily report: the closing count, prep made against what was needed, Bulk sent and
// received, and what is still open. It only puts the server's own answers into words (backend/night_count_status.py,
// prep_progress.py and bulk_supply.py). Something nobody recorded is said that way and is never a zero.
const ZONE = "America/New_York";   // all three stores
// The day it is at the stores, whatever clock the device is set to.
export const storeToday = () => new Date().toLocaleDateString("en-CA", { timeZone: ZONE });
const round = n => String(Math.round(Number(n) * 100) / 100);
const storeName = id => RESTAURANTS.find(r => r.id === id || (id === "papa" && r.id === "papa_leonis"))?.short || id;
const has = (row, ...codes) => (row?.exceptions || []).some(e => codes.includes(e.code));
const text = (row, ...codes) => nightBefore(row.exceptions.find(e => codes.includes(e.code)).text);
// The server words these for that morning. On a report beside the day's own closing count, "last night" is the night before.
const nightBefore = t => String(t || "").replace(/^Check before prep: /, "").replace(/\blast night's closer\b/gi, "the closer the night before").replace(/\blast night's Bulk count\b/gi, "the Bulk count from the night before").replace(/^./, c => c.toUpperCase());
// The store's own day a saved time falls on.
export const dayAt = at => { const d = asDate(at); return !at || Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-CA", { timeZone: ZONE }); };
export const timeAt = at => { const d = asDate(at); return !at || Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: ZONE }); };

// An amount as prep_progress.py gives it: in the item's own container when it is exact there, else in its base unit.
export const amountText = a => !a || a.base_quantity == null ? null : a.quantity != null && a.unit ? `${round(a.quantity)} ${a.unit}` : baseText(a.base_quantity, a.base_unit);
// A Bulk line's amount: in its container when that is a tidy number, else in its base unit.
export function lineText(l, base) {
  if (base == null) return null;
  const n = Number(base) / Number(l.factor), tidy = Number(l.factor) > 0 && !!l.source_unit && Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
  return tidy ? `${round(n)} ${l.source_unit}` : baseText(base, l.base_unit);
}

// How many items were planned on a part of the count that night. Today's plans say less of a day gone by: a part retired
// since was still due then, and one set up since wasn't.
const plannedThen = f => f.items_planned_then ?? f.items_in_scope;
// The closing count, one row for each part of the walk. over: the night is behind us, so a part nobody saved was missed.
export function countRows(night, over) {
  return (night?.flows || []).filter(f => f.status === "submitted" || plannedThen(f) !== 0).map(f => {
    const c = f.count, missed = c?.not_counted || [];
    return { track: f.track, name: partName(f.track), event: c?.event_id || f.track, saved: f.status === "submitted", over, whole: !!c?.whole_store, by: c?.counted_by || null, at: c?.performed_at || null, lines: c?.lines ?? null, corrected: !!c?.corrected,
      planned: f.items_in_scope ?? null, missed: missed.map(m => ({ id: m.product_id || m.name, name: m.name, why: REASON_TEXT[m.reason] || "wasn't counted" })), later: (c?.counted_later || []).map(i => i.name) };
  });
}
// A count of the whole store is on every part, so its missed items are only counted once.
export const missedItems = rows => new Set(rows.flatMap(r => r.missed.map(m => `${r.event}:${m.id}`))).size;

// One prep item: what was needed, what was made, and where that leaves it. A need that couldn't be worked out, and an
// amount that can't be confirmed, are null here and are said in words. listed: from the dated prep list, whose made
// amount is only what a manager has reviewed, so a batch corrected since reads as less than was made.
function prepLine(l, need, over, listed = false) {
  const look = has(l, "review_required", "plan_issue"), changed = listed && l.state === "review_required", asked = Number(need?.base_quantity ?? 0), made = changed || l.made?.base_quantity == null ? null : Number(l.made.base_quantity), cook = has(l, "waiting_acceptance"), extra = has(l, "not_linked") && Number(l.not_linked?.base_quantity) > 0;
  // extra: made and recorded, but never tied to the list, so the list alone would call it short.
  const state = look ? "look" : cook ? "waiting" : l.state === "unconfirmed" || made == null ? "unknown" : extra && (made < asked || !asked) ? "loose" : need ? (made >= asked ? "met" : made > 0 ? "short" : "none") : made > 0 ? "met" : "none";
  const closed = over || l.state === "finished_short", left = need && made != null ? Math.max(asked - made, 0) : 0;
  const words = { unknown: has(l, "not_linked") && l.not_linked ? `Not confirmed, ${amountText(l.not_linked)} recorded` : "Not confirmed", look: look && text(l, "review_required", "plan_issue"), waiting: "A cook's report is waiting for a yes", loose: `${amountText(l.not_linked)} more recorded, not tied to the list`, met: need && asked > 0 && made > asked ? "Made, with extra" : "Made", short: closed ? `Short ${left ? partOf(need, left) : ""}`.trim() : "Not finished", none: closed ? "No production saved" : "Not started" }[state];
  return { id: l.product_id || l.task_id || l.name, name: l.name, need: need && !asked ? "None" : amountText(need), made: made ? amountText(l.made) : null, changed, state, words, asked, closed, ended: l.state === "finished_short", cook, cooks: has(l, "shortage_reported"), comments: said(l) };
}
// The shortage in the unit the need is shown in.
function partOf(need, left) {
  const factor = need.quantity != null && Number(need.quantity) > 0 ? Number(need.base_quantity) / Number(need.quantity) : 0;
  return factor && need.unit ? `${round(left / factor)} ${need.unit}` : baseText(left, need.base_unit);
}
// What people had to say about the item: a cook's shortage report, why a batch was corrected, and the note saved with what
// was made. The Bulk sheet writes how it was entered around its comment (BulkPrepSheet.js itemNote), so only the comment is
// kept from one of those, and what the app fills in when a cook types nothing is left out.
const typed = t => /^Bulk prep sheet\b/.test(t) ? (t.match(/\nComment: ([\s\S]*?)(?:\nRun note: |$)/) || [])[1] : /^(Reported from My shift$|Cook reported )/.test(t) ? "" : t;
const said = l => [...new Set((l.comments || []).map(c => (c.source === "Production note" ? typed((c.text || "").trim()) : /^(shortage|correction)/i.test(c.source) ? c.text : "") || "")
  .map(t => t.trim()).filter(Boolean).map(t => /[.!?]$/.test(t) ? t : `${t}.`))];
// An item on the Bulk run that is on the dated list too: cooks' reports are only on the list's copy of it.
const withReports = (line, item) => item ? { ...line, exceptions: [...(line.exceptions || []), ...(item.exceptions || []).filter(e => ["waiting_acceptance", "shortage_reported"].includes(e.code))], comments: [...(line.comments || []), ...(item.comments || []).filter(c => /^shortage/i.test(c.source))] } : line;

// One part's prep for the day (a prep-progress answer), or why there is none. A kitchen's Bulk for another store isn't
// in here: it is that store's stock and has its own place on the page (Jeff 2026-12-24).
export function prepPart(track, progress, over) {
  const name = partName(track), bad = partFailed(progress), run = progress.bulk_run?.run_day ? progress.bulk_run : null, dated = progress.dated || {}, items = dated.items || [], lines = run?.own?.lines || [], blocked = run?.own?.message ? nightBefore(run.own.message) : null;
  const onRun = new Set(lines.map(l => l.product_id)), names = new Set(lines.map(l => l.name)), theirs = new Set((run?.made_for || []).flatMap(c => (c.lines || []).map(l => l.name)).filter(x => !names.has(x)));
  // With no amounts to go by for the whole run, one line says why; what was made is still shown.
  const quietly = r => blocked && r.state === "look" && !r.cook && !r.cooks;
  const own = lines.map(l => { const r = prepLine(withReports(l, items.find(i => i.product_id === l.product_id)), l.need, over); return quietly(r) ? { ...r, state: r.made ? "met" : "off", words: r.made ? "Made" : "" } : r; }).filter(r => r.state !== "off");
  // An item with the name of one this kitchen makes for another store, and none of its own on the run: with nothing recorded
  // it is only the other store's amount. With something recorded nobody but a person can say whose it is, so it is shown and asked.
  const whose = r => theirs.has(r.name) ? { ...r, comments: [...r.comments, "Another store's Bulk has an item by this name. Check whose this is."] } : r;
  const rows = [...own, ...items.filter(i => !onRun.has(i.product_id)).map(i => prepLine(i, i.planned, over, true)).filter(r => !theirs.has(r.name) || r.made || r.cook || r.cooks || r.changed || r.state === "loose").map(whose)];
  // What the run or the list needed none of, and nobody made, is only counted.
  const shown = rows.filter(r => r.asked > 0 || r.made || r.cook || r.cooks || ["look", "waiting", "unknown", "loose"].includes(r.state)), wanted = shown.filter(r => r.asked > 0 || r.state === "look");
  const loose = (progress.other_production || []).map(o => whose({ id: `loose:${o.product_id}`, name: o.name, made: amountText(o.made), comments: said(o) }));
  const why = bad || blocked || (rows.length || lines.length ? null : dated.has_plan ? "The list had nothing on it to make." : track === "bulk" ? (progress.bulk_run?.run_day === false ? "Not a Bulk run day." : "No Bulk amounts for this day.") : "No prep list was made for this day.");
  // The list can be read while how far its tasks got can't: then what was made isn't known, which is neither done nor missed.
  const unknown = shown.filter(r => r.state === "unknown"), unsure = !bad && dated.has_plan && dated.message && (unknown.length || !lines.length) ? ended(dated.message) : null;
  return { track, name, failed: bad, blocked, unknown: unknown.map(r => r.name), unsure, why, onRun: !!lines.length, held: has(dated, "not_released") && !dated.message, rows: shown, wanted: wanted.length, met: wanted.filter(r => r.state === "met").length, none: rows.length - shown.length, loose };
}

const step = (r, action) => (r.events || []).find(e => e.action === action);
// Bulk that moved between two stores and belongs to this day: asked for this run, or sent or checked in on this day.
// side "in": this store's own Bulk, made elsewhere. side "out": what this kitchen made for another store.
export function bulkMoves(supply, store, day) {
  return (supply?.requests || []).filter(r => r.status !== "cancelled" && (r.store_id === store || r.maker_store_id === store) && (r.run_date === day || [step(r, "fulfill"), step(r, "accept")].some(e => e && dayAt(e.created_at) === day))).map(r => {
    const side = r.store_id === store ? "in" : "out", sent = step(r, "fulfill"), got = step(r, "accept"), other = storeName(side === "in" ? r.maker_store_id : r.store_id);
    const lines = r.lines.filter(l => Number(l.requested_base_quantity) > 0 || Number(l.sent_base_quantity) > 0 || (side === "in" && Number(l.held_base_quantity) > 0)).map(l => {
      const asked = Number(l.requested_base_quantity || 0), went = l.sent_base_quantity == null ? null : Number(l.sent_base_quantity), kept = Number(l.held_base_quantity || 0), still = Number(l.still_there_base_quantity || 0), came = l.accepted_base_quantity == null ? null : Number(l.accepted_base_quantity);
      return { id: l.ordinal, product: l.product_id, name: l.name, asked: asked > 0 ? lineText(l, asked) : null, came: went > 0, enough: came != null && came >= asked, sent: went === 0 ? "None" : lineText(l, went), got: came === 0 ? "None" : lineText(l, came), there: side === "in" && kept + still > 0 ? lineText(l, kept + still) : null,
        // Made short of what was asked (sent and kept), and lost on the way: sent, not received, and not still at the kitchen.
        short: went != null && asked > went + kept ? lineText(l, asked - went - kept) : null, lost: came != null && went > came + still ? lineText(l, went - came - still) : null };
    });
    return { id: r.id, side, other, status: r.status, run: r.run_date, spot: r.kind === "spot", sentAt: sent?.created_at || null, gotAt: got?.created_at || null, moved: lines.some(l => l.came), done: [sent, got].some(e => e && dayAt(e.created_at) === day), lines };
  });
}
// Why a run day has no Bulk from the kitchen: nothing was sent to it, or the amounts couldn't be worked out.
export function noRequest({ progress, supply, store, day }, over) {
  const copy = progress.bulk?.bulk_run?.run_day ? progress.bulk.bulk_run.copy : null;
  if (!copy || copy.request) return null;
  if ((supply?.requests || []).some(r => r.store_id === store && r.status === "cancelled" && r.kind !== "spot" && r.run_date === day)) return "The request for this run was cancelled, and no other was sent.";
  return copy.message ? nightBefore(copy.message) : has(copy, "not_requested") ? `The Bulk count ${over ? "was never" : "hasn't been"} sent to ${storeName(copy.maker_store_id)} for this run${over ? "" : " yet"}.` : null;
}

// What this store checked in or threw out from what the Bulk kitchen was still holding for it, on this day. The read
// keeps a week of these, so an older day says it can't tell.
export function heldMoves(supply, day, today) {
  const m = supply?.made_not_received; if (!m) return { rows: [], known: true };
  const week = new Date(`${today}T12:00:00Z`); week.setUTCDate(week.getUTCDate() - 6);
  const show = x => lineText({ factor: x.factor, source_unit: x.source_unit, base_unit: x.base_unit }, x.base_quantity);
  return { known: day >= week.toISOString().slice(0, 10), rows: (m.recent || []).filter(x => dayAt(x.performed_at) === day).map(x => ({ id: x.id, name: x.name, amount: show(x), out: x.action === "thrown_out" })) };
}

const sentence = t => t.charAt(0).toUpperCase() + t.slice(1), ended = t => /[.!?]$/.test(t) ? t : `${t}.`;
const list = names => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
// What somebody still has to look at from this day. over: the day has ended. quiet: nothing was done at all, so what
// only says that it wasn't done is left to the page's own line. Each one stands on what the records say now, so one that
// was dealt with since is gone. recent: last night or today, when stock past its date is news.
export function openFlags({ night, supply, progress, store, day, over, recent, quiet = false }) {
  const out = [], add = (id, title, detail) => out.push({ id, title, detail }), seen = new Set(), missed = over && !quiet;
  for (const f of night?.flows || []) {
    if (missed && f.status === "missing" && plannedThen(f) !== 0) add(`missing:${f.track}`, `${partName(f.track)} wasn't counted`, "Nobody saved this part of the count that night.");
    const c = f.count, id = c?.event_id || f.track, gone = c?.not_counted || []; if (!c || seen.has(id)) continue; seen.add(id);   // a whole-store count is on every part, and is said once
    if (gone.length) add(`uncounted:${f.track}`, gone.length === 1 ? `${gone[0].name} has no count` : `${gone.length} ${c.whole_store ? "" : `${partName(f.track)} `}items have no count`, gone.length === 1 ? `It ${REASON_TEXT[gone[0].reason] || "wasn't counted"}.` : `${gone.map(m => `${m.name} ${REASON_TEXT[m.reason] || "wasn't counted"}`).join(". ")}.`);
    for (const k of c.checks || []) add(`check:${k.product_id || k.name}:${k.asked}:${k.source_unit || ""}`, `Check the number for ${k.name}`, sentence(checkText(k).slice(k.name.length + 2)));
  }
  for (const [track, p] of Object.entries(progress)) {
    const part = prepPart(track, p, over), of = state => part.rows.filter(r => r.state === state);
    if (part.held && missed) add(`held:${track}`, `The ${part.name} list was never released`, "The kitchen couldn't see it.");
    if (part.unknown.length || part.unsure) add(`unconfirmed:${track}`, `${part.name} prep isn't confirmed`, [part.unknown.length > 3 ? `What was made of ${part.unknown.length} items isn't known.` : part.unknown.length ? `What was made of ${list(part.unknown)} isn't known.` : "", part.unsure || ""].filter(Boolean).join(" "));
    if (part.blocked && missed) add(`blocked:${track}`, `${part.name} amounts couldn't be worked out`, ended(part.blocked));
    const look = of("look"), none = of("none").filter(r => r.asked > 0 && (missed || r.ended));
    if (look.length) add(`look:${track}`, look.length === 1 ? `${look[0].name} needs a look` : `${look.length} ${part.name} items need a look`, look.length === 1 ? ended(look[0].words) : look.map(r => `${r.name}: ${ended(r.words)}`).join(" "));
    for (const r of part.rows) if (r.cook) add(`waiting:${track}:${r.id}`, `Accept or send back what was made: ${r.name}`, "A cook's report is waiting in Approvals.");
    for (const r of of("loose")) add(`loose:${track}:${r.id}`, `${r.name} isn't tied to the prep list`, `${r.asked > 0 ? `${r.need} needed` : "None needed"}, ${r.made || "none"} tied to the list, ${r.words.replace(", not tied to the list", "")}.`);
    for (const r of of("short")) if (r.closed) add(`short:${track}:${r.id}`, `${r.name} came up short`, [`${r.need} needed, ${r.made} saved.`, ...r.comments].join(" "));
    if (none.length) add(`none:${track}`, none.length === 1 ? `${none[0].name}: no production saved` : `${none.length} ${part.name} items: no production saved`, none.map(r => [none.length === 1 ? `${r.need} needed.` : `${r.name}, ${r.need} needed.`, ...r.comments].join(" ")).join(" "));
    for (const r of part.rows) if (r.cooks && !(r.state === "short" && r.closed) && !none.includes(r)) add(`said:${track}:${r.id}`, `A cook reported ${r.name} short`, r.comments.join(" "));
  }
  const why = missed ? noRequest({ progress, supply, store, day }, over) : null;
  if (why) add("not_requested", "No Bulk was asked for on a run day", ended(why));
  for (const r of bulkMoves(supply, store, day)) {
    if (r.side === "out") { if (r.status === "requested" && over && r.run <= day) add(`unsigned:${r.id}`, `Bulk for ${r.other} isn't signed off`, "Sign off what was made and sent."); continue; }
    if (r.status === "sent") add(`receive:${r.id}`, `Bulk from ${r.other} isn't checked in`, r.moved ? `Signed off ${dayAt(r.sentAt) === day ? `at ${timeAt(r.sentAt)}` : "on another day"}. Check in what arrived.` : r.lines.some(l => l.there) ? `None of it was sent. ${r.other} kept it all there.` : `${r.other} signed off that none was made.`);
    if (r.status === "requested" && over && r.run <= day) add(`unsigned:${r.id}`, `Bulk from ${r.other} isn't signed off yet`, "Until it is, nothing can be checked in.");
    // A later run or a spot prep closes what one delivery was short, so once it is checked in only what is still owed counts.
    const owed = l => r.status !== "accepted" || (supply.open_shortfalls || []).some(o => o.request_id === r.id && o.product_id === l.product), short = r.lines.filter(l => l.short && owed(l)), lost = r.lines.filter(l => l.lost && (l.enough || owed(l)));
    if (short.length) add(`made_short:${r.id}`, `${r.other} made less than was asked`, `${short.map(l => `${l.name}: ${l.short} short`).join(". ")}.`);
    if (lost.length) add(`lost:${r.id}`, "Less came than was sent", `${lost.map(l => `${l.name}: ${l.lost} didn't come`).join(". ")}.`);
  }
  const past = recent ? (supply?.made_not_received?.lots || []).filter(l => l.past_date).map(l => l.name) : [];
  if (past.length) add("past_date", `${list(past)} at the Bulk kitchen ${past.length === 1 ? "is" : "are"} past ${past.length === 1 ? "its" : "their"} date`, "Made for this store and never received. Have it thrown out and record it.");
  return out;
}

// Whether anything was done that day: a count, production, or Bulk signed off, checked in or picked up. A list or a
// request made ahead isn't work done. A closed day looks the same as a missed one, so the page asks.
export const nothingDone = ({ night, supply, progress, store, day, today }) => !(night?.flows || []).some(f => f.status === "submitted") && !bulkMoves(supply, store, day).some(m => m.done) && !heldMoves(supply, day, today).rows.length
  && Object.entries(progress).every(([t, p]) => { const part = prepPart(t, p, true); return !part.failed && !part.loose.length && !part.rows.some(r => r.made || r.cook || r.cooks || ["loose", "unknown"].includes(r.state) || r.changed); });
