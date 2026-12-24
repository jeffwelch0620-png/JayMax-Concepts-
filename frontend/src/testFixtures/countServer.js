// An invented store for the count, stock and stations pages: enough of backend/prep_observations.py, prep_batches.py,
// stations.py, night_count_status.py and actual_inventory_api.py to open each page and save, with their refusals and
// their replay of a request sent twice. state.lose holds calls whose answer never comes back though the save landed.
// Every name, amount and price is made up.
const HASH = "b".repeat(64), fail = (status, detail) => { throw Object.assign(new Error(detail), { response: { status, data: { detail } } }); };
export const cid = n => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const before = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

export function countServer({ store = "berts", day }) {
  let ids = 800; const next = () => cid(ids += 1), last = before(day, 1), at = (d, t) => `${d} ${t}.123456+00:00`;
  const s = { lose: [], answers: {}, held: null, open: [], history: [], counts: [], full: {}, layout: null, night: {}, sent: [], recorded: [] };
  const once = async (name, key, body, act) => { const said = JSON.stringify(body), had = s.answers[key]; if (had && had.said !== said) fail(409, "This request key was used for a different record."); const r = had ? { ...had.answer, replayed: true } : act(); s.answers[key] = had || { said, answer: r }; s.sent.push([name, body]);
    if (s.lose.includes(name)) { s.lose.splice(s.lose.indexOf(name), 1); throw new Error("Network Error"); } return r; };

  // Prepared items, last night's count and what was made.
  const prepared = [["Sample ranch", "qt", "bucket", "16", "bulk", 2, 4], ["Sample diced onion", "lb", "third pan", "3", "daily", 3, 5], ["Sample marinara", "qt", "half pan", "8", "daily", 1, 3], ["Sample bar cucumbers", "lb", "quarter pan", "2", store === "berts" ? "salad" : "daily", null, 4]];
  const products = prepared.map(([name, base], i) => ({ id: cid(20 + i), product_id: cid(10 + i), name, base_unit: base })), tracks = Object.fromEntries(prepared.map((p, i) => [cid(10 + i), p[4]]));
  const profiles = prepared.flatMap(([, , unit, per], i) => [{ id: cid(30 + i), product_version_id: cid(20 + i), source_unit: unit, base_units_per_source_unit: per }, { id: cid(40 + i), product_version_id: cid(20 + i), source_unit: "full bucket", base_units_per_source_unit: "20" }]);
  const zones = [{ zone_code: "walk-in", name: "Walk-in", walk_position: 1, product_ids: products.map(p => p.product_id) }, { zone_code: "station", name: "Station", walk_position: 2, product_ids: [cid(11), cid(13)] }];
  const counted = prepared.map((p, i) => [p, i]).filter(([p]) => p[5] != null);
  const observed = [{ id: cid(50), purpose: "count", kind: "initial", business_date: last, performed_at: at(day, "02:10:00"), review_snapshot: { lines: counted.map(([p, i]) => ({ product_id: cid(10 + i), profile_id: cid(30 + i), quantity: String(p[5]), factor: p[3], base_quantity: String(p[5] * Number(p[3])) })) } }];
  const recipes = prepared.map((p, i) => ({ id: cid(60 + i), product_id: cid(10 + i), outputUnit: p[2], reviewNeeded: i === 3, entered_yield: "1", usable_base_yield: p[3], lines: [{ id: cid(70 + i), source_kind: "raw", source_unit: "lb", factor: "1", entered_quantity: "2" }] }));
  const batch = (id, i, d, time, amount, extra = {}) => ({ id: cid(id), root_id: cid(id), predecessor_id: null, store_id: store, revision: 1, kind: "initial", business_date: d, performed_at: at(d, time), product_id: cid(10 + i), recipe_version_id: cid(60 + i), base_unit: prepared[i][1], reason: "Recorded from the prep list", request_key: cid(id + 500),
    review_snapshot: { outputUnit: prepared[i][2], usableBaseOutput: String(amount * Number(prepared[i][3])), batch: { recipe_version_id: cid(60 + i), planned_batches: String(amount), output_quantity: String(amount), performed_at: `${d}T10:00:00-05:00`, business_date: d, timezone_name: "America/New_York", calendar_date_confirmed: true, single_output_confirmed: true, note: "Recorded from the prep list",
      inputs: [{ recipe_line_id: cid(70 + i), quantity: String(amount * 2), source_unit: "lb", factor: "1", measurement_basis: "recipe_estimate", source_batch_id: null, included_loss_quantity: null, evidence: "Recipe amount", loss_evidence: null }] } }, ...extra });
  s.batches = [batch(80, 0, day, "14:30:00", 2), batch(81, 1, day, "15:10:00", 4), batch(82, 2, last, "16:00:00", 3), batch(83, 0, before(day, 20), "16:00:00", 5)];
  const current = () => s.batches.filter(b => !s.batches.some(n => n.predecessor_id === b.id));

  // Stations.
  const stations = [["GRL", "Grill"], ["PZA", "Pizza"], ["PRP", "Prep"], ["SLD", "Salad"]].map(([code, name]) => ({ code, name, department: "BOH", active: true })), roster = ["Sample cook", "Sample prep lead", "Sample pizza cook"].map((name, i) => ({ id: cid(90 + i), name, role: "staff", active: true }));
  s.defaults = { [cid(10)]: "PRP", [cid(11)]: "PRP", [cid(12)]: "PZA" };
  const stint = (m, code, d, time) => ({ stint_id: next(), staff_member_id: m.id, staff_name: m.name, station_code: code, station_name: stations.find(x => x.code === code).name, business_date: d, started_at: at(d, time), ended_at: null });
  s.open = [stint(roster[0], "GRL", day, "15:00:00"), stint(roster[2], "PZA", last, "20:00:00")]; s.history = [s.open[0]];
  s.shortages = [{ id: cid(95), staff_name: "Sample cook", reason: "out_of_ingredient", short_quantity: "2", note: "Case was opened yesterday", reported_at: at(day, "17:20:00"), task_snapshot: { name: "Sample diced onion", source_unit: "third pan" } }];
  const board = () => ({ store_id: store, business_date: day, stations, roster, open: [...s.open], history: [...s.history], shortages: s.shortages, products: products.map(p => ({ product_id: p.product_id, name: p.name, station_code: s.defaults[p.product_id] || null })) });

  // Purchased items.
  const items = [["cheese", "Sample shredded cheese", "lb", "Walk-in"], ["fries", "Sample fries", "lb", "Freezer"], ["flour", "Sample flour", "lb", "Dry storage"], ["oil", "Sample fryer oil", "lb", "Dry storage"], ["boxes", "Sample to-go boxes", "each", ""]];
  const scope = { header: { id: cid(1), revision: 1, note: "First list" }, items: items.map(([code, name, base]) => ({ item_code: code, base_unit: base, name_snapshot: name, location_notes: "Every storage area" })) };
  const unitProfiles = [{ item_code: "cheese", base_unit: "lb", source_unit: "case", base_units_per_source_unit: "20", stale: false }, { item_code: "fries", base_unit: "lb", source_unit: "case", base_units_per_source_unit: "30", stale: false }];
  const place = (name, codes) => ({ location_code: name.toLowerCase().replace(/\W+/g, "-"), name, items: codes });
  s.layout = { header: { id: cid(2), scope_id: cid(1), revision: 1 }, locations: [place("Walk-in", ["cheese"]), place("Freezer", ["fries", "cheese"]), place("Dry storage", ["flour", "oil", "boxes"])] };
  const saveCount = (body, key) => {
    const replaced = id => s.counts.some(c => c.corrects_snapshot_id === id);
    if (body.corrects_snapshot_id ? replaced(body.corrects_snapshot_id) : s.counts.some(c => c.scope_id === body.scope_id && c.count_date === body.count_date && c.timing === body.timing)) fail(409, body.corrects_snapshot_id ? "This count already has a recount; correct the latest replacement" : "This date already has a count; recount it instead");
    if (body.lines.length !== scope.items.length) fail(422, "Include every item in the physical count scope exactly once; leave uncounted values blank");
    const lines = body.lines.map(l => { const total = body.layout_id ? l.locations.some(q => q.counted_quantity == null) ? null : l.locations.reduce((n, q) => n + Number(q.counted_quantity), 0) : l.counted_quantity;
      if (body.layout_id && l.counted_quantity != null) fail(422, "Leave the item total blank; it is added up from its locations");
      if (total != null && l.base_units_per_counted_unit == null) fail(422, "A measured count needs a verified conversion to inventory units");
      if (l.inventory_value != null && total == null) fail(422, "Inventory value needs a measured quantity");
      if (l.confirmed && (total == null || l.inventory_value == null || !l.note.trim())) fail(422, "Confirm the measured quantity, explicit value and note for every completed line");
      return { ...l, counted_quantity: total == null ? null : total.toFixed ? total.toFixed(10) : total, inventory_value: l.inventory_value == null ? null : Number(l.inventory_value).toFixed(2) }; });
    const header = { id: next(), request_key: key, scope_id: body.scope_id, scope_revision: 1, count_date: body.count_date, timing: body.timing, note: body.note, corrects_snapshot_id: body.corrects_snapshot_id, layout_id: body.layout_id || null, status: lines.every(l => l.confirmed) ? "complete" : "incomplete" };
    s.counts.unshift(header); s.full[header.id] = { header, lines, layout: body.layout_id ? s.layout : null, scope }; return s.full[header.id];
  };

  // Last night: Bulk by a closer with one item missed, the other parts by nobody.
  s.night[last] = { bulk: { event_id: cid(50), counted_by: "Sample closer", performed_at: at(day, "02:10:00"), lines: 12, corrected: false, not_counted: [{ product_id: cid(13), name: "Sample pulled pork", reason: "not_found" }] } };
  const flows = store === "berts" ? ["bulk", "daily", "salad"] : ["bulk", "daily"];
  const setup = () => ({ products, profiles, events: [...observed, ...s.recorded], lots: [], rawItems: [], tracks, policy: { timezone_name: "America/New_York" }, zoneLayout: { header: { id: cid(3), revision: 2 }, zones }, proposedZoneLayout: { zones },
    lastCounts: Object.fromEntries(counted.map(([p, i]) => [cid(10 + i), { business_date: last, performed_at: at(day, "02:10:00"), base_quantity: String(p[5] * Number(p[3])) }])), pars: Object.fromEntries(prepared.map((p, i) => [cid(10 + i), String(p[6] * Number(p[3]))])) });
  return { state: s, day, last, scope, products,
    nativePrepObservationSetup: async () => setup(),
    previewNativePrepObservation: async () => ({ reviewHash: HASH, review: { lines: [] } }),
    saveNativePrepObservation: async (rid, purpose, body, key) => once("saveCount", key, body, () => { const flow = body.body.track, d = body.body.business_date, taken = body.body.performed_at; if (s.recorded.some(e => e.performed_at === taken)) fail(409, "A prep count is already saved for this time. Correct it instead."); (s.night[d] ||= {})[flow] = { event_id: next(), counted_by: "Sample manager", performed_at: body.body.performed_at, lines: body.body.lines.length, corrected: false, not_counted: [] }; const e = { id: next(), request_key: key }; s.recorded.push({ ...e, purpose: "other", performed_at: taken }); return { event: e }; }),
    nightCountStatus: async (rid, night) => ({ store_id: store, night, flows: flows.filter(track => track !== "salad" || s.night[night]?.salad).map(track => ({ track, status: s.night[night]?.[track] ? "submitted" : "missing", count: s.night[night]?.[track] || null, items_in_scope: prepared.filter(p => p[4] === track).length })) }),
    nativePrepBatchSetup: async () => ({ recipes, lots: [], events: current(), policy: { timezone_name: "America/New_York" } }),
    nativePrepBatchHistory: async (rid, root) => ({ events: s.batches.filter(b => b.root_id === root) }),
    nativePrepCorrectionReview: async (rid, id) => ({ store_id: store, selectedEventId: id, gate: s.held ? { status: "held", reason: "Prep or waste uses this output. Resolve its dependent records before correcting this batch." } : s.batches.some(b => b.predecessor_id === id) ? { status: "held", reason: "Batch was corrected or voided. Select its current record." } : { status: "eligible_for_preview", reason: "" }, containers: s.held === "containers" ? [{ fill: { source_batch_id: cid(80) }, moves: [], allocated: "16", voided: false }] : [], wasteHistory: [], batchHistory: s.batches, preparedInputHistory: s.held === "batch" ? [{ event_id: cid(82), source_batch_id: id, side: "apply", quantity: "-3" }] : [], taskLinks: [{ id: cid(96), batch_root_id: cid(81) }], savedPeriods: [], reviewHash: HASH }),
    previewNativePrepBatchChange: async (rid, id) => { if (s.batches.some(b => b.predecessor_id === id)) fail(409, "Batch was corrected or voided. Select its current record."); return { reviewHash: HASH, review: {} }; },
    saveNativePrepBatchChange: async (rid, id, body, key) => once("saveFix", key, body, () => { const old = s.batches.find(b => b.id === id), c = body.change; if (s.batches.some(b => b.predecessor_id === id)) fail(409, "Batch was corrected or voided. Select its current record.");
      const i = products.findIndex(p => p.product_id === old.product_id), e = { ...old, id: next(), predecessor_id: id, revision: old.revision + 1, kind: c.kind, reason: c.reason, request_key: key, review_snapshot: c.kind === "void" ? { batch: null, usableBaseOutput: null } : { outputUnit: old.review_snapshot.outputUnit, usableBaseOutput: String(Number(c.replacement.output_quantity) * Number(prepared[i][3])), batch: c.replacement } }; s.batches.push(e); return { event: e }; }),
    stationBoard: async () => board(),
    moveStation: async (rid, d, body, key) => once("move", key, body, () => { const now = s.open.find(x => x.staff_member_id === body.staff_member_id), m = roster.find(x => x.id === body.staff_member_id); if (now?.station_code === body.station_code) fail(409, "Already on that station"); if (!now && !body.station_code) fail(409, "This person is not on a station");
      if (now) { s.open = s.open.filter(x => x !== now); s.history = s.history.map(h => h === now ? { ...h, ended_at: at(day, "18:00:00") } : h); } if (body.station_code) { const st = stint(m, body.station_code, day, "18:00:00"); s.open.push(st); s.history.push(st); } return { replayed: false, board: board() }; }),
    setProductStation: async (rid, id, body, key) => once("default", key, body, () => { s.defaults[id] = body.station_code; return { product_station: {} }; }),
    actualSetup: async () => ({ scope, scopes: [scope.header], layout: s.layout, proposedLayout: { locations: s.layout?.locations || [] }, items: items.map(([code, name, base, area]) => ({ code, name, base_unit: base, storage_area: area })), unitProfiles, baseUnits: ["lb", "each"] }),
    actualCounts: async () => [...s.counts], actualClosed: async () => [], actualHandoffs: async () => [], staffCountSheets: async () => [], actualScopeDetails: async () => scope,
    actualCount: async (rid, id) => s.full[id] || fail(404, "Physical count not found at this location"),
    actualSaveCount: async (rid, body, key) => once("saveItems", key, body, () => saveCount(body, key)),
  };
}
