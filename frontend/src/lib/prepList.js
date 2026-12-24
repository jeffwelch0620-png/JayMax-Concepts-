import { simpleBatch } from "../components/StaffPrepProduction";
import { DEFAULT_TIMEZONE } from "./zoneCount";

// Today's list (Jeff 2026-12-22, step 2 of the new screens): plain words and amounts for the dated prep list the
// server works out (backend/prep_day_tasks.py). Nothing here decides an amount; it shows the server's and says what
// the manager changed. The weekday or weekend amounts are the manager's choice, never guessed from the date.
export const short = v => String(Number(Number(v).toFixed(3)));
// The server writes times as "2026-12-22 02:10:00.123456+00:00", which Safari may not read as it is.
export const asDate = at => new Date(String(at || "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
export const clock = at => { const d = asDate(at); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
export const isAmount = v => /^\d+(\.\d{1,3})?$/.test(String(v).trim());
export const CHANGE_REASONS = ["Busier than usual", "Slower than usual", "Some already made", "Low on product"];
export const SEND_BACK_REASONS = ["The amount looks wrong", "It's for another item", "It has to be made again"];

export const activePlans = (planning, track) => (planning?.plans || []).filter(p => p.active && p.track === track);
// Weekday and weekend amounts that are all the same need no choice.
export const needsGroup = plans => plans.some(p => p.schedule === "daily" && Number(p.weekday_par) !== Number(p.weekend_par));

// What the list is worked out from: the saved list's own entries, or a fresh start on last night's count. A saved
// list whose count was replaced uses the newer count, and a change to an item that has since moved is dropped.
export function startInputs(draft, track, who) {
  const plans = activePlans(draft.planning, track), saved = draft.current?.review_snapshot?.inputs, latest = draft.counts.find(c => c.latest)?.id || null;
  if (!saved) return { track, day_group: needsGroup(plans) ? null : "weekday", count_event_id: latest, overrides: [], note: `Made by ${who}` };
  return { ...saved, count_event_id: latest, overrides: saved.overrides.filter(o => plans.some(p => p.id === o.planning_version_id)) };
}
export const requestOf = inputs => ({ track: inputs.track, day_group: inputs.day_group, count_event_id: inputs.count_event_id, note: inputs.note,
  overrides: [...inputs.overrides].sort((a, b) => a.planning_version_id.localeCompare(b.planning_version_id)) });
export const withChange = (inputs, planId, change) => ({ ...inputs, overrides: [...inputs.overrides.filter(o => o.planning_version_id !== planId), ...(change ? [{ planning_version_id: planId, ...change }] : [])] });
// A manager's own changes, kept apart from the saved list so another manager's changes to other items stay: the list
// they were made on (base), the pars they picked, and one entry for each item (null: back to the suggested amount).
export function withWork(start, work, plans) {
  const inputs = Object.entries(work?.changes || {}).reduce((i, [id, c]) => withChange(i, id, c), start);
  return { ...inputs, day_group: work?.day_group || start.day_group, overrides: inputs.overrides.filter(o => plans.some(p => p.id === o.planning_version_id)) };
}
// The saved list still says what is on screen, so it can be released without saving again.
export const sameInputs = (saved, inputs) => { const key = i => JSON.stringify([i.day_group, i.count_event_id, i.note, [...i.overrides].map(o => [o.planning_version_id, o.kind, o.quantity == null ? null : Number(o.quantity), o.reason]).sort()]); return !!saved && key(saved) === key(inputs); };

const inUnit = (v, base, t) => v != null ? `${short(v)} ${t.source_unit}` : base != null && Number(t.factor) > 0 ? `${short(Number(base) / Number(t.factor))} ${t.source_unit}` : null;
const batches = n => `${short(n)} ${Number(n) === 1 ? "batch" : "batches"}`;
export const taskAmount = t => t.planned_quantity == null ? null : `${short(t.planned_quantity)} ${t.source_unit}`;
// The math behind a line, in the item's own unit: par, what was counted, what is short and the whole batches it takes.
export function taskMath(t) {
  if (t.override_reason) return t.mode === "omit" ? `Skipped: ${t.override_reason}` : `Set by a manager: ${t.override_reason}`;
  if (t.issue) return null;
  if (t.mode === "fixed_quantity") return "The set amount for this day";
  if (t.target_par == null) return null;
  const have = inUnit(t.counted_quantity, t.counted_base_quantity, t), need = inUnit(t.needed_quantity, t.needed_base_quantity, t), yieldText = inUnit(t.batch_yield, t.batch_base_yield, t);
  return `Par ${short(t.target_par)}${have ? `, have ${have}` : ", not counted"}. ${Number(t.needed_base_quantity) > 0 ? `Short ${need}${t.batches != null && yieldText ? `, so ${batches(t.batches)} of ${yieldText}` : ""}.` : "Enough on hand."}`;
}
// Items whose recipe, unit or pars changed since they were reviewed: the server won't work out a list that has one on it.
export const heldPlans = (plans, inputs, day) => plans.filter(p => { const o = inputs.overrides.find(x => x.planning_version_id === p.id);
  return p.reviewNeeded && (o ? o.kind !== "omit" : p.schedule === "daily" || (p.schedule === "recurring" && (p.recur_days || []).includes((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7))); });
export const taskProblem = t => !t.included || t.planned_quantity != null ? null : /count is missing/i.test(t.issue || "") ? "Not counted last night. Count it, or set the amount to make." : t.issue || "The amount isn't known. Set the amount to make.";
export function groupTasks(tasks) {
  const known = t => t.included && t.planned_quantity != null;
  return { problems: tasks.filter(t => t.included && t.planned_quantity == null), make: tasks.filter(t => known(t) && Number(t.planned_quantity) > 0),
    enough: tasks.filter(t => known(t) && !(Number(t.planned_quantity) > 0)), off: tasks.filter(t => !t.included) };
}

// One released item: what was planned, what counts so far, and where it stands.
// reports: what cooks sent in for this list that no manager has decided on.
export function releasedRows(execution, assignments = [], events = [], reports = []) {
  const linked = new Set(execution.completions.map(c => c.effective_batch.root_id));
  return execution.tasks.filter(t => t.included && Number(t.planned_quantity) > 0).map(t => {
    const p = execution.task_progress.find(x => x.task_id === t.id), a = assignments.find(x => x.task_id === t.id), done = execution.completions.filter(c => c.task_id === t.id), f = Number(t.factor);
    const made = Number(p?.reviewed_base_quantity || 0) / f;
    const left = Math.max(0, Number((Number(t.planned_quantity) - made).toPrecision(12)));
    return { id: t.id, task: t, left: made > 0 ? String(Number(left.toFixed(9))) : String(t.planned_quantity), reports: reports.filter(e => e.task_id === t.id), name: t.task_snapshot.name, unit: t.task_snapshot.source_unit, planned: Number(t.planned_quantity), made, assignment: a, progress: p,
      state: p?.needs_review || done.some(c => c.needs_review) ? "changed" : p?.closed ? "done" : made > 0 ? "started" : "open", changed: done.filter(c => c.needs_review), links: done.length,
      // Recorded for this item and day, but not on this list yet: a save that stopped half way, or one made on another page.
      loose: events.filter(e => e.kind !== "void" && e.business_date === execution.prep_date && e.product_id === t.product_id && e.recipe_version_id === t.recipe_version_id && !linked.has(e.root_id)) };
  });
}
export const batchAmount = (event, row) => event?.review_snapshot?.usableBaseOutput == null ? null : `${short(Number(event.review_snapshot.usableBaseOutput) / Number(row.task.factor))} ${row.unit}`;

// A report still waiting for a manager: sent, and neither taken back nor decided.
export const waitingReport = h => { const e = h.events.at(-1); return e.kind === "submit" && !h.decisions.some(d => d.decision === "accepted" || d.submission_id === e.id) ? e : null; };
// Production a manager records from the list: the amount made, with ingredients counted from the recipe. A recipe that
// uses another prep item needs to know which batch of it was used.
export const preparedLines = recipe => (recipe?.lines || []).filter(l => l.source_kind === "prepared");
export function madeBatch({ setup, row, day, made, who, note, lots = {} }) {
  const recipe = (setup.recipes || []).find(r => r.id === row.task.recipe_version_id);
  if (!recipe || recipe.reviewNeeded) throw new Error("This item's recipe needs a look before what was made can be recorded.");
  if (preparedLines(recipe).some(l => !lots[l.id])) throw new Error("Choose which batch was used first.");
  const blank = { recipe_version_id: recipe.id, inputs: recipe.lines.map(l => ({ recipe_line_id: l.id, quantity: "", source_unit: l.source_unit, factor: l.factor, source_batch_id: l.source_kind === "prepared" ? lots[l.id] : null })) };
  return simpleBatch(blank, recipe, made, [`Prep list ${day}: ${who} recorded ${short(made)} ${row.unit}`, note.trim()].filter(Boolean).join(". "), day, setup.policy?.timezone_name || DEFAULT_TIMEZONE, undefined, { source_unit: row.unit, factor: row.task.factor });
}
