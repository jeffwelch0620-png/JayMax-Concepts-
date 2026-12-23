// An invented prep server for one store, day and list: enough of backend/prep_day_tasks.py, prep_execution.py,
// staff_prep_tasks.py and prep_batches.py to walk a list from last night's count to done, with their refusals: a moved
// revision, a missing sign-off for changed amounts (may.change), an item under review. A key seen before gets the first
// answer again. state.lose holds calls whose answer never comes back though the save landed. Every name is made up.
const HASH = "a".repeat(64), fail = (status, detail) => { throw Object.assign(new Error(detail), { response: { status, data: { detail } } }); };
export const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export function prepServer({ store = "berts", day, track = "daily", items, count = true, events = [], members = [["Sample cook", 71], ["Sample prep lead", 72]], reports = [] }) {
  let ids = 500; const next = () => uid(ids += 1);
  const plans = items.map((x, i) => ({ id: uid(100 + i), product_id: uid(200 + i), recipe_version_id: uid(300 + i), unit_profile_id: uid(400 + i), track, active: true, schedule: x.off ? "on_demand" : "daily", weekday_par: String(x.par), weekend_par: String(x.weekend ?? x.par), reviewNeeded: !!x.review }));
  const s = { list: null, versions: 0, phase: "draft", events: [], assignments: {}, links: [], closed: {}, batches: [...events], saved: 0, count: count ? uid(90) : null, may: { change: true }, lose: [], answers: {}, changedPeople: [], people: members.map(([name, n]) => ({ id: uid(n), store_id: store, name, active: true })) };
  const amount = (x, i, inputs) => {
    const o = inputs.overrides.find(v => v.planning_version_id === plans[i].id), base = { ordinal: i + 1, product_id: plans[i].product_id, planning_version_id: plans[i].id, recipe_version_id: plans[i].recipe_version_id, name: x.name, source_unit: x.unit, base_unit: "qt", factor: String(x.factor || 1), issue: null, override_reason: o?.reason || null, batch_yield: null, batch_base_yield: null }, whole = { batch_yield: String(x.batch), batch_base_yield: String(x.batch * (x.factor || 1)) };
    if (x.review && (o ? o.kind !== "omit" : !x.off)) fail(409, "A scheduled prep definition, recipe or unit changed; review its standing plan before generating tasks");
    if (o ? o.kind === "omit" : x.off) return { ...base, included: false, mode: "omit", planned_quantity: "0" };
    if (o) return { ...base, included: true, mode: o.kind, planned_quantity: o.quantity };
    const par = inputs.day_group === "weekend" ? x.weekend ?? x.par : x.par;
    if (!inputs.count_event_id || x.have == null) return { ...base, included: true, mode: "target_par", target_par: String(par), planned_quantity: null, issue: "Physical prep count is missing for this product; no zero stock assumed" };
    const need = Math.max(0, par - x.have), batches = Math.ceil(need / x.batch);
    return { ...base, ...whole, included: true, mode: "target_par", target_par: String(par), counted_quantity: String(x.have), needed_quantity: String(need), needed_base_quantity: String(need * (x.factor || 1)), batches: String(batches), planned_quantity: String(batches * x.batch) };
  };
  const review = inputs => { const tasks = items.map((x, i) => amount(x, i, inputs)); return { store_id: store, prep_date: day, track, inputs, tasks, unresolved_tasks: tasks.filter(t => t.included && t.planned_quantity == null).length, status: "draft", execution_ready: false }; };
  const hash = r => `${JSON.stringify(r.tasks.map(t => t.planned_quantity)).split("").reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16)}${HASH}`.slice(0, 64);
  const tasks = () => !s.list ? [] : s.list.review_snapshot.tasks.map((t, i) => ({ id: s.list.tasks[i], product_id: t.product_id, recipe_version_id: t.recipe_version_id, included: t.included, planned_quantity: t.planned_quantity, factor: t.factor, task_snapshot: t }));
  // The server's own time format, and its replay of a request it has already done.
  const at = time => `${day} ${time}.123456+00:00`;
  const once = async (name, key, body, act) => { const said = JSON.stringify(body), had = s.answers[key]; if (had && had.said !== said) fail(409, "Request key belongs to another request"); const r = had ? { ...had.answer, ...(name === "savePrepDayDraft" ? { current_draft: s.list } : {}), replayed: true } : act(); s.answers[key] = had || { said, answer: r };
    if (s.lose.includes(name)) { s.lose.splice(s.lose.indexOf(name), 1); throw new Error("Network Error"); } return r; };
  const signOff = inputs => { if (inputs.overrides.length && !s.may.change) fail(403, "Preparing more or less than par needs sign-off from the General Manager, the Prep Manager, the Operations & Integration Lead or an owner"); };
  const latest = root => s.batches.filter(b => b.root_id === root).at(-1);
  const execution = () => ({ store_id: store, prep_date: day, track, revision: s.events.length, status: s.phase, draft_version_id: s.list?.id || null, draft: s.list, release: s.phase === "released" ? s.events.filter(e => e.action === "release").at(-1) : null, progress_supported: true, history: s.events, tasks: tasks(),
    completions: s.links.map(l => ({ execution_id: l.id, task_id: l.task_id, effective_batch: latest(l.root_id), needs_review: latest(l.root_id).id !== l.seen })),
    task_progress: tasks().map(t => { const mine = s.links.filter(l => l.task_id === t.id), made = mine.reduce((n, l) => n + Number(latest(l.root_id).review_snapshot.usableBaseOutput || 0), 0), look = mine.some(l => latest(l.root_id).id !== l.seen);
      return { task_id: t.id, reviewed_base_quantity: String(made), effective_base_quantity: String(made), closed: !!s.closed[t.id], needs_review: look, status: look ? "needs_review" : s.closed[t.id] ? "complete" : made ? "in_progress" : "open", links: [] }; }) });
  const recipes = items.map((x, i) => ({ id: uid(300 + i), product_id: uid(200 + i), entered_yield: String(x.batch), usable_base_yield: String(x.batch * (x.factor || 1)), outputUnit: x.unit, reviewNeeded: false,
    lines: [{ id: uid(600 + i), source_kind: x.uses ? "prepared" : "raw", source_unit: "lb", factor: "1", entered_quantity: "2", source_snapshot: x.uses ? { recipe: { product_id: uid(799), name: x.uses } } : {} }] }));
  const server = {
    state: s, plans, tasks, execution,
    prepDayDraft: async () => ({ store_id: store, prep_date: day, track, current: s.list, execution_status: s.phase, planning: { plans, products: items.map((x, i) => ({ product_id: uid(200 + i), name: x.name })), unitProfiles: [] }, counts: s.count ? [{ id: s.count, latest: true, performed_at: at("02:10:00") }] : [] }),
    previewPrepDayDraft: async (rid, d, inputs, version) => { signOff(inputs); if (version !== s.versions) fail(409, "Dated prep draft changed. Refresh and review your retained entries."); const r = review(inputs); return { review: r, reviewHash: hash(r) }; },
    savePrepDayDraft: async (rid, d, body, version, key) => once("savePrepDayDraft", key, [body, version], () => { signOff(body.draft); if (s.phase === "released") fail(409, "This list is released. Reopen it before changing it."); if (version !== s.versions) fail(409, "Dated prep draft changed. Refresh and review your retained entries."); const r = review(body.draft); if (hash(r) !== body.expected_review_hash) fail(409, "Planning, recipe, unit or physical count changed. Review a fresh preview.");
      s.versions += 1; s.saved += 1; s.assignments = {}; s.list = { id: next(), list_id: uid(1), store_id: store, revision: s.versions, status: "draft", review_hash: hash(r), review_snapshot: r, source_changed: false, tasks: r.tasks.map(next) }; return { request_key: key, draft: s.list, current_draft: s.list }; }),
    prepExecution: async () => execution(),
    previewPrepExecution: async (rid, d, t, command, version) => { if (version !== s.events.length) fail(409, "Prep execution changed. Refresh and review the retained command."); if (command.action === "release" && review(s.list.review_snapshot.inputs).unresolved_tasks) fail(409, "Unknown task quantities must be resolved before release"); return { reviewHash: HASH, review: { command, draft_review_hash: s.list.review_hash } }; },
    savePrepExecution: async (rid, d, t, body, version, key) => once("savePrepExecution", key, [body, version], () => { if (version !== s.events.length) fail(409, "Prep execution changed. Refresh and review the retained command."); const c = body.command, e = { id: next(), action: c.action, revision: s.events.length + 1, recorded_at: at("11:05:00"), task_id: c.task_id, request_key: key };
      if (["link", "complete"].includes(c.action) && s.links.some(l => l.root_id === s.batches.find(b => b.id === c.batch_event_id).root_id)) fail(409, "This batch is already on a list");
      s.events.push(e);
      if (c.action === "release") s.phase = "released"; if (c.action === "reopen") s.phase = "draft";
      if (["link", "complete"].includes(c.action)) s.links.push({ id: e.id, task_id: c.task_id, root_id: s.batches.find(b => b.id === c.batch_event_id).root_id, seen: c.batch_event_id });
      if (["finish", "complete"].includes(c.action)) s.closed[c.task_id] = true;
      if (c.action === "reconcile") { s.links.find(l => l.id === c.link_event_id).seen = c.batch_event_id; s.closed[c.task_id] = c.task_complete; }
      return { request_key: key, event: e, current: execution() }; }),
    staffPrepTaskSetup: async () => ({ store_id: store, day, track, execution: execution(), members: s.people, assignments: tasks().map(t => ({ task_id: t.id, current: s.assignments[t.id] || null, history: [], roster_changed: s.changedPeople.includes(s.assignments[t.id]?.staff_member_id), current_member: s.people.find(m => m.id === s.assignments[t.id]?.staff_member_id) || null })) }),
    previewStaffPrepAssignment: async (rid, d, t, body) => ({ reviewHash: HASH, review: { assignment: body, member: s.people.find(m => m.id === body.staff_member_id) || null } }),
    saveStaffPrepAssignment: async (rid, d, t, body, key) => once("saveStaffPrepAssignment", key, body, () => { if (body.assignment.expected_revision !== (s.assignments[body.assignment.task_id]?.revision || 0)) fail(409, "Assignment changed. Refresh."); const a = { id: next(), ...body.assignment, revision: body.assignment.expected_revision + 1, request_key: key }; s.assignments[a.task_id] = a; return { assignment: a, current: {} }; }),
    nativePrepBatchSetup: async () => ({ recipes, lots: [{ id: uid(700), product_id: uid(799), performed_at: at("12:00:00"), base_unit: "qt", remainingRecordedQuantity: "9" }, { id: uid(701), product_id: uid(799), performed_at: at("09:00:00"), base_unit: "qt", remainingRecordedQuantity: "0" }], events: s.batches.filter(b => latest(b.root_id) === b), policy: { timezone_name: "America/New_York" } }),
    previewNativePrepBatch: async (rid, batch) => ({ reviewHash: HASH, review: { batch } }),
    saveNativePrepBatch: async (rid, body, key) => once("saveNativePrepBatch", key, body, () => { const id = next(), i = recipes.findIndex(r => r.id === body.batch.recipe_version_id), e = { id, root_id: id, store_id: store, kind: "initial", source_kind: "production", business_date: body.batch.business_date, product_id: recipes[i].product_id, recipe_version_id: recipes[i].id, base_unit: "qt", request_key: key, review_snapshot: { usableBaseOutput: String(Number(body.batch.output_quantity) * Number(items[i].factor || 1)), batch: body.batch } }; s.batches.push(e); return { event: e }; }),
    staffProductionReviewSetup: async () => ({ store_id: store, day, track, selected_member_id: null, accountingEffect: "none", submissions: reports }),
  };
  return server;
}
