import React from "react";
import * as api from "../lib/api";
import { page } from "../testFixtures/page";
import { HoldingFor, MadeNotReceived } from "./MadeNotReceived";
import { Receive } from "./ManagerToday";
import { storeName } from "./BulkSupply";
import { needsAction } from "../lib/needsAction";
import { mathText } from "./BulkPrepSheetNew";
// Invented Bert's stock that is still at Rudd's.
jest.mock("../lib/api");
const lot = (more = {}) => ({ request_id: "r1", ordinal: 1, store_id: "berts", product_id: "p1", name: "Sample ranch", base_unit: "fl_oz", source_unit: "bucket", factor: "640", packaging: "Buckets", made_on: "2026-12-22", last_day: "2026-12-28", day: 3, past_date: false,
  signed_at: "2026-12-22 23:20:08+00:00", movable_base_quantity: "1280", waiting_base_quantity: "0", ...more });
const data = (lots = [lot()], more = {}) => ({ today: "2026-12-24", last_count_at: "2026-12-22 03:00:00+00:00", lots, holding: [], recent: [], ...more });
let p, done; beforeEach(() => { p = page(); done = jest.fn(); api.moveHeldBulk.mockImplementation(async (rid, body, key) => ({ request_key: key })); });
afterEach(() => p.close());
const show = d => p.show(<MadeNotReceived rid="berts" data={d} maker="Rudd's" onDone={done} />), sent = () => api.moveHeldBulk.mock.calls.map(c => c[1]);

test("what is still there shows as this store's, and any part of it can be received", async () => {
  await show(data()); expect(p.text()).toContain("Made, not received"); expect(p.text()).toContain("Yours, still at Rudd's."); expect(p.all("not-received")[0].textContent).toContain("day 3. Use it before Mon, Dec 28. Buckets2 bucket");
  await p.press("Receive Sample ranch"); await p.type("Received Sample ranch", "1.5"); await p.press("Receive 1.5 bucket");
  expect(sent()).toEqual([{ action: "received", lines: [{ request_id: "r1", ordinal: 1, base_quantity: "960" }] }]); expect(done).toHaveBeenCalledTimes(1);
});
test("more than is there can't be received, and a lost answer sends the same save again", async () => {
  await show(data()); await p.press("Receive Sample ranch"); await p.type("Received Sample ranch", "3"); expect(p.button("Receive 3 bucket").disabled).toBe(true); await p.type("Received Sample ranch", "2");
  api.moveHeldBulk.mockRejectedValueOnce(new Error("Network Error")); await p.press("Receive 2 bucket"); expect(p.text()).toContain("This wasn't confirmed"); expect(p.button("Receive Sample ranch").disabled).toBe(true); expect(done).not.toHaveBeenCalled();
  await p.press("Try the same save again"); const [a, b] = api.moveHeldBulk.mock.calls; expect(b).toEqual(a); expect(done).toHaveBeenCalledTimes(1);
});
test("a second press after a save sends nothing until what is left is read again", async () => {
  const d = data(); await show(d); await p.press("Receive Sample ranch"); await p.type("Received Sample ranch", "1"); await p.press("Receive 1 bucket"); expect(p.button("Receive 1 bucket")).toBeUndefined(); expect(p.button("Receive Sample ranch").disabled).toBe(true);
  await show(data([lot({ movable_base_quantity: "640" })])); await p.press("Receive Sample ranch"); await p.press("Receive 1 bucket"); expect(sent()).toHaveLength(2);
});
test("a save whose answer was lost is done with once the page shows it landed", async () => {
  await show(data()); await p.press("Receive Sample ranch"); await p.type("Received Sample ranch", "1"); api.moveHeldBulk.mockRejectedValueOnce(new Error("Network Error")); await p.press("Receive 1 bucket"); expect(p.button("Try the same save again")).toBeDefined();
  await show(data()); expect(p.button("Try the same save again")).toBeDefined(); await show(data([lot({ movable_base_quantity: "640" })])); expect(p.button("Try the same save again")).toBeUndefined(); expect(p.text()).not.toContain("confirmed"); expect(p.button("Receive Sample ranch").disabled).toBe(false);
});
test("after a count it asks whether that count already has it", async () => {
  await show(data([lot()], { last_count_at: "2026-12-24 03:14:00+00:00" })); await p.press("Receive Sample ranch"); expect(p.text()).toContain("Was it here for the last count"); expect(p.button("Receive 2 bucket").disabled).toBe(true);
  await p.press("Yes, it's in that count"); await p.press("Receive 2 bucket"); expect(sent()[0].in_count_at).toBe("2026-12-24 03:14:00+00:00");
  api.moveHeldBulk.mockClear(); await show(data([lot()], { last_count_at: "2026-12-24 03:14:00+00:00" })); await p.press("Receive Sample ranch"); await p.press("No, it just got here"); await p.press("Receive 2 bucket"); expect(sent()[0]).toMatchObject({ not_in_count_at: "2026-12-24 03:14:00+00:00" });
});
test("day 7 says to throw it out, with the reason filled in", async () => {
  await show(data([lot({ day: 7, past_date: true })])); expect(p.text()).toContain("This is day 7. It doesn't count toward what you need any more. Throw it out."); await p.press("Throw out Sample ranch"); await p.press("Throw out 2 bucket");
  expect(sent()).toEqual([{ action: "thrown_out", reason: "past_date", lines: [{ request_id: "r1", ordinal: 1, base_quantity: "1280" }] }]);
});
test("a fresh one needs a reason, and one on its way is checked in first", async () => {
  await show(data([lot(), lot({ request_id: "r2", name: "Sample sauce", movable_base_quantity: "0", waiting_base_quantity: "640" })])); await p.press("Throw out Sample ranch"); expect(p.button("Throw out 2 bucket").disabled).toBe(true); await p.press("Can't find it"); expect(p.button("Throw out 2 bucket").disabled).toBe(false);
  expect(p.all("not-received")[1].textContent).toContain("It was sent and isn't checked in yet."); expect(p.button("Receive Sample sauce")).toBeUndefined();
});
test("a mistake is taken back", async () => {
  await show(data([], { recent: [{ id: "m1", name: "Sample ranch", action: "received", base_quantity: "640", base_unit: "fl_oz", source_unit: "bucket", factor: "640", recorded_at: "2026-12-24 15:00:00+00:00" }] })); expect(p.text()).toContain("Nothing is waiting there.");
  await p.press("Take back Sample ranch, 1 bucket"); expect(sent()).toEqual([{ action: "taken_back", move_id: "m1" }]); expect(done).toHaveBeenCalled();
});
test("nothing shows before the server is set up for it, or with nothing to say", async () => { await show(null); expect(p.text()).toBe(""); await show(data([])); expect(p.text()).toBe(""); });
test("the Bulk kitchen sees whose stock it holds, with nothing to press", async () => {
  await p.show(<HoldingFor lots={[lot({ past_date: true, day: 8 })]} storeName={storeName} />); expect(p.text()).toContain("Holding for Bert's"); expect(p.text()).toContain("Leave it out of your count."); expect(p.text()).toContain("Past its date."); expect(p.box.querySelectorAll("button")).toHaveLength(0);
});

const delivery = { id: "r9", store_id: "berts", status: "sent", events: [{ action: "fulfill", created_at: "2026-12-22 23:20:08+00:00" }], lines: [{ ordinal: 1, name: "Sample ranch", base_unit: "fl_oz", source_unit: "bucket", factor: "640", sent_base_quantity: "1920", packaging: "Buckets" }] };
const receive = held => { api.signBulkStep.mockResolvedValue({ request: { id: "r9" } }); return p.show(<Receive rid="berts" request={delivery} by="Sample manager" held={held} onDone={done} />); }, step = () => api.signBulkStep.mock.calls[0][2];
test("three sent and two here: the rest is still at the kitchen, or it didn't come", async () => {
  await receive(data([])); await p.type("Received Sample ranch", "2"); expect(p.button("Save what came").disabled).toBe(true); await p.press("Still at the Bulk kitchen"); await p.press("Save what came");
  expect(step().lines).toEqual([{ ordinal: 1, base_quantity: "1280", still_there_base_quantity: "640" }]);
  api.signBulkStep.mockClear(); await p.press("It didn't come"); await p.press("Save what came"); expect(step().lines).toEqual([{ ordinal: 1, base_quantity: "1280" }]);
});
test("a whole delivery checked in after a count says if that count has it; before the server is set up nothing is asked", async () => {
  await receive(data([], { last_count_at: "2026-12-24 03:14:00+00:00" })); expect(p.button("It all came").disabled).toBe(true); await p.press("Yes, it's in that count"); await p.press("It all came"); expect(step().in_count_at).toBe("2026-12-24 03:14:00+00:00");
  api.signBulkStep.mockClear(); await p.show(null); await receive(undefined); await p.type("Received Sample ranch", "2"); await p.press("Save what came"); expect(step()).toEqual({ action: "accept", note: "Received by Sample manager", lines: [{ ordinal: 1, base_quantity: "1280" }] });
});
test("an answer about one count isn't used for a newer one", async () => {
  const at = t => data([], { last_count_at: t }); await receive(at("2026-12-24 03:14:00+00:00")); await p.press("No, it just got here"); expect(p.button("It all came").disabled).toBe(false);
  await p.show(<Receive rid="berts" request={delivery} by="Sample manager" held={at("2026-12-25 03:14:00+00:00")} onDone={done} />); expect(p.button("It all came").disabled).toBe(true);
});
test("stock past its date is one thing for the manager to do", () => {
  const act = lots => needsAction({ supply: { store_id: "berts", requests: [], made_not_received: data(lots) } }); expect(act([lot()])).toEqual([]);
  expect(act([lot({ past_date: true })])).toEqual([expect.objectContaining({ kind: "past_date", title: "Sample ranch at the Bulk kitchen is past its date" })]); expect(act([lot({ past_date: true }), lot({ past_date: true, name: "Sample sauce" })])[0].title).toBe("2 of your items at the Bulk kitchen are past their date");
});
test("the prep sheet's math names it", () => {
  const l = { store_id: "berts", name: "Pizza sauce", par: "3", source_unit: "bucket", factor: "640", par_batches: "3.00", on_hand_batches: "1.00", need_batches: "1.00", batches: "1", batch_base_yield: "640", batch_yield: "1", need_base_quantity: "640", incoming_base_quantity: "640", incoming_batches: "1.00", base_unit: "fl_oz" };
  expect(mathText(l)).toContain("− made, not received 1 batch = need 1 batch"); expect(mathText({ ...l, incoming_base_quantity: "0" })).not.toContain("not received");
});
