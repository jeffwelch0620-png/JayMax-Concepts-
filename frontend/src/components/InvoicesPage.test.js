import React, { act } from "react";
import * as api from "../lib/api";
import { buyingServer } from "../testFixtures/buyingServer";
import { page } from "../testFixtures/page";
import { InvoicesPage, lineGap, lineSays } from "./InvoicesPage";
jest.mock("../lib/api", () => jest.createMockFromModule("../lib/api"));
let server, p, opened;
const begin = () => { p = page(); global.crypto.subtle = { digest: async () => new Uint8Array(32).fill(10).buffer }; };
beforeEach(() => { sessionStorage.clear(); opened = []; server = buyingServer({ day: "2026-12-23" }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); begin(); Object.defineProperty(File.prototype, "arrayBuffer", { configurable: true, value: async () => new Uint8Array([1]).buffer }); });
afterEach(() => p.close());
const show = (props = {}) => p.show(<InvoicesPage rid="berts" actorId="sample-manager" onOpen={id => opened.push(id)} {...props} />), openFile = name => p.press(`Open ${name}`), posts = () => server.sentAs("postPurchase"), line = n => p.all(`invoice-line-${n}`)[0].textContent;
const openNew = async () => { await show(); await openFile("us-foods-sample.csv from Wednesday, Dec 23"); };
const rest = async () => { await p.press("SAMPLE CHEESE SHREDDED is right"); await p.press("It's Sample fries"); await p.type("Counted in, line 2", "case"); await p.type("In each, line 2", "30"); await p.press("SAMPLE FRIES 3/8 is right"); await p.type("What it is, line 3", "nonfood"); await p.press("SAMPLE FOIL WRAP is right"); };

test("the list shows each file, and one opens to its invoice", async () => {
  await show(); expect(p.text()).toContain("us-foods-sample.csv"); expect(p.text()).toContain("Brought in Wednesday, Dec 23"); await openFile("us-foods-sample.csv from Wednesday, Dec 23"); expect(p.text()).toContain("US Foods invoice SAMPLE-501"); expect(p.text()).toContain("Lines $430.25 + Fees $8.00 + Tax $2.34 = Invoice total $440.59");
  await p.press("Back to all invoices"); expect(p.text()).toContain("Bring an invoice in"); await p.press("Purchase history"); expect(opened).toEqual(["history"]);
});
test("charges on no line show in the sum as a separate store cost", async () => {
  const d = server.doc("SAMPLE-501"); Object.assign(d.header, { fees_source: null, tax_source: null }); Object.assign(d.totals, { storeCost: "12.00", statedTotal: "442.25" });
  await openNew(); expect(p.text()).toContain("Lines $430.25 + Store cost not on lines $12.00 = Invoice total $442.25"); expect(p.text()).toContain("kept as a separate store cost"); expect(p.text()).not.toContain("isn't explained");
});
test("a line says what it will record, and what's missing, and nothing is taken as right by itself", async () => {
  await openNew(); expect(line(1)).toContain("Sample shredded cheese: 5 cases of 20 lb, 100 lb in all."); expect(line(2)).toContain("Pick which item this is."); expect(p.button("SAMPLE FRIES 3/8 is right").disabled).toBe(true); expect(p.text()).toContain("3 lines still to look at."); expect(p.button("Put it on the record").disabled).toBe(true);
});
test("an invoice goes on the record once every line is looked at, with the day it came and its dollars confirmed", async () => {
  await openNew(); await rest(); expect(p.text()).toContain("Pick the day it arrived first."); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); expect(p.text()).toContain("Tick the box about dollars first."); await p.tick("SAMPLE-501 is in US dollars"); await p.press("Put it on the record");
  expect(posts()).toHaveLength(1); const [, body] = posts()[0]; expect(body).toMatchObject({ confirmed_currency: "USD", received_date: "2026-12-23" }); expect(body.lines).toEqual([expect.objectContaining({ item_code: "berts_1", received_quantity: "5", received_unit: "case", base_units_per_received_unit: "20", verified: true, note: "Checked against the invoice" }), expect.objectContaining({ item_code: "berts_2", base_unit: "lb", received_quantity: "3" }), expect.objectContaining({ classification: "nonfood", movement_kind: "no_inventory", item_code: null, received_quantity: null })]);
  expect(p.text()).toContain("On the record"); expect(p.text()).toContain("Your purchase was saved and confirmed."); await p.press("Show what was saved"); expect(p.text()).toContain("berts_1");
});
test("changing a line after it was looked at asks for another look", async () => { await openNew(); await p.press("SAMPLE CHEESE SHREDDED is right"); expect(line(1)).toContain("Looked at"); await p.press("Change SAMPLE CHEESE SHREDDED"); await p.type("How many, line 1", "4"); expect(line(1)).toContain("4 cases of 20 lb, 80 lb in all"); expect(p.button("SAMPLE CHEESE SHREDDED is right")).toBeTruthy(); });
test("a lost answer locks what was sent, and it can be checked or sent again without a second save", async () => {
  await openNew(); await rest(); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.tick("SAMPLE-501 is in US dollars"); server.state.lose.push("postPurchase"); await p.press("Put it on the record"); expect(p.text()).toContain("What you sent is locked until the answer is known"); expect(p.field("Day SAMPLE-501 arrived").disabled).toBe(true);
  await p.press("Check if it was saved"); expect(p.text()).toContain("On the record"); expect(server.state.history.filter(h => h.document_number === "SAMPLE-501")).toHaveLength(2); expect(posts()).toHaveLength(1);
});
test("what was sent and never confirmed is offered again after a reload", async () => {
  await openNew(); await rest(); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.tick("SAMPLE-501 is in US dollars"); api.postPurchase.mockRejectedValueOnce(new Error("Network Error")); await p.press("Put it on the record"); await p.close(); begin(); await show(); expect(p.text()).toContain("Something sent from here isn't settled yet.");
});
test("an invoice someone else put on the record says so and sends nothing more", async () => {
  await openNew(); await rest(); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.tick("SAMPLE-501 is in US dollars"); const d = server.doc("SAMPLE-501"); await server.postPurchase("berts", d.id, { received_date: "2026-12-23", lines: d.lines.map(l => ({ line_id: l.id, classification: "nonfood", movement_kind: "no_inventory" })) }, "other"); await p.press("Put it on the record");
  expect(p.text()).toContain("Someone else already put this invoice on the record"); expect(p.button("Send the same thing again").disabled).toBe(true);
});
test("an invoice on hold says why and can't be saved; one on the record shows no boxes", async () => { await show(); await openFile("pfg-sample.csv from Tuesday, Dec 22"); expect(p.text()).toContain("On hold: This invoice number was used before by this supplier"); expect(p.button("Put it on the record")).toBeUndefined(); await p.press("Back to all invoices"); await openFile("us-foods-last-week.csv from Thursday, Dec 17"); expect(p.text()).toContain("On the record"); expect(p.all("invoice-line-1")).toHaveLength(0); });
test("what went back is typed as a plain number and sent the way the server wants it", async () => {
  await show(); await openFile("us-foods-credit.csv from Monday, Dec 21"); expect(p.text()).toContain("US Foods credit SAMPLE-477"); await p.type("What happened, line 1", "physical_return"); expect(p.field("How many, line 1").value).toBe("2"); expect(line(1)).toContain("Pick the day it went back."); await p.type("Day, line 1", "2026-12-22"); expect(line(1)).toContain("2 cases of 20 lb went back, 40 lb in all."); expect([...p.field("Purchase, line 1").options].map(o => o.text)).toEqual(["It isn't listed", "SAMPLE-477, SAMPLE CHEESE SHREDDED, Tuesday, Dec 22"]);
  await p.press("SAMPLE CHEESE SHREDDED is right"); await p.tick("SAMPLE-477 is in US dollars"); await p.press("Put it on the record"); expect(posts()[0][1].lines[0]).toMatchObject({ movement_kind: "physical_return", received_quantity: "-2", movement_date: "2026-12-22", original_line_id: null }); expect(posts()[0][1].received_date).toBeNull(); expect(p.text()).toContain("On the record");
});
test("what was checked is still there after the file is closed, or another page was opened, until it's on the record", async () => {
  const drafts = new Map(), name = "us-foods-sample.csv from Wednesday, Dec 23"; await show({ drafts }); await openFile(name); expect(drafts.size).toBe(0); await p.press("SAMPLE CHEESE SHREDDED is right"); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.press("Back to all invoices"); await openFile(name); expect(p.text()).toContain("2 lines still to look at.");
  await p.close(); begin(); await show({ drafts }); await openFile(name); expect(line(1)).toContain("Looked at"); expect(p.field("Day SAMPLE-501 arrived").value).toBe("2026-12-23"); await p.press("It's Sample fries"); await p.type("Counted in, line 2", "case"); await p.type("In each, line 2", "30"); await p.press("SAMPLE FRIES 3/8 is right"); await p.type("What it is, line 3", "nonfood"); await p.press("SAMPLE FOIL WRAP is right"); await p.tick("SAMPLE-501 is in US dollars"); await p.press("Put it on the record"); expect(p.text()).toContain("On the record"); expect(drafts.size).toBe(0);
});
test("taking back what was typed leaves nothing kept, and a case size set later fills in the lines nobody touched", async () => {
  const drafts = new Map(), name = "us-foods-sample.csv from Wednesday, Dec 23", back = async () => { await p.press("Back to all invoices"); await openFile(name); }; await show({ drafts }); await openFile(name); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.tick("SAMPLE-501 is in US dollars"); expect(drafts.size).toBe(1); await p.type("Day SAMPLE-501 arrived", ""); await p.tick("SAMPLE-501 is in US dollars"); expect(drafts.size).toBe(0);
  await p.press("SAMPLE CHEESE SHREDDED is right"); server.doc("SAMPLE-501").lines[1].unitProfileSuggestion = { item_code: "berts_2", base_unit: "lb", source_unit: "case", base_units_per_source_unit: "30" }; await back(); expect(line(1)).toContain("Looked at"); expect(line(2)).toContain("Sample fries: 3 cases of 30 lb, 90 lb in all.");
});
test("an invoice that lands after the page was left keeps nothing behind", async () => {
  let land; const real = api.postPurchase.getMockImplementation(), drafts = new Map(); api.postPurchase.mockImplementation((...a) => new Promise(r => { land = () => r(real(...a)); })); await show({ drafts }); await openFile("us-foods-sample.csv from Wednesday, Dec 23"); await rest(); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.tick("SAMPLE-501 is in US dollars"); await p.press("Put it on the record"); expect(p.text()).not.toContain("isn't settled yet"); await p.close(); begin(); expect(drafts.size).toBe(1); await act(async () => land()); expect(drafts.size).toBe(0);
});
test("a plain no says nothing was saved, and the lines can be changed without starting over", async () => {
  const drafts = new Map(); await show({ drafts }); await openFile("us-foods-sample.csv from Wednesday, Dec 23"); await rest(); await p.press("Change SAMPLE FRIES 3/8"); await p.type("Measured in, line 2", "oz"); await p.press("SAMPLE FRIES 3/8 is right"); await p.type("Day SAMPLE-501 arrived", "2026-12-23"); await p.tick("SAMPLE-501 is in US dollars"); await p.press("Put it on the record"); expect(p.text()).toContain("Item inventory unit is already lb"); expect(p.text()).toContain("The answer was no, so nothing was saved.");
  await p.press("Let go of it and change a line"); await p.press([...p.box.querySelectorAll("button")].find(b => /^Confirm discard/i.test(b.textContent)).textContent); expect(line(1)).toContain("Looked at"); await p.press("Change SAMPLE FRIES 3/8"); await p.type("Measured in, line 2", "lb"); await p.press("SAMPLE FRIES 3/8 is right"); await p.press("Put it on the record"); expect(p.text()).toContain("On the record");
});
test("an invoice being typed in is still there after a file is opened", async () => { await show(); await p.type("Manual supplier", "pfg"); await openFile("pfg-sample.csv from Tuesday, Dec 22"); await p.press("Back to all invoices"); expect(p.field("Manual supplier").value).toBe("pfg"); });
test("a slow start says it's loading, never that invoices aren't set up", async () => { let say; api.purchaseCapabilities.mockReturnValueOnce(new Promise(r => { say = r; })); await show(); expect(p.text()).toContain("Loading"); await act(async () => say({ enabled: false })); expect(p.text()).toContain("Invoices aren't set up for this store yet."); });
test("a file is brought in once and opens", async () => {
  await show(); const f = new File(["a"], "new-sample.csv", { type: "text/csv" }), input = p.field("Invoice file"); await act(async () => { Object.defineProperty(input, "files", { configurable: true, value: [f] }); input.dispatchEvent(new Event("change", { bubbles: true })); }); await p.press("Bring it in"); await act(async () => new Promise(r => setTimeout(r, 0)));
  expect(server.sentAs("capturePurchase")).toEqual(["new-sample.csv"]); expect(p.text()).toContain("1 invoice in this file"); expect(server.state.files.filter(x => x.original_filename === "new-sample.csv")).toHaveLength(1);
});
test("a supplier's pack that needs setting opens its form", async () => { await show({ focus: { restaurantId: "berts", itemCode: "berts_1", skuId: server.state.items[0].vendorSkus[0].id } }); const fold = [...p.box.querySelectorAll("details")].find(d => d.textContent.startsWith("Set how much is in a case")); expect(fold.open).toBe(true); });
test("what a line needs, for each kind of thing that can happen", () => {
  const r = { classification: "food", movement_kind: "receipt", item_code: "a", base_unit: "lb", received_quantity: "0", received_unit: "case", base_units_per_received_unit: "20" };
  expect(lineGap(r, "0")).toBe(""); expect(lineGap({ ...r, received_quantity: "-1" }, "5")).toBe("Type how many came in."); expect(lineGap({ ...r, base_units_per_received_unit: "0" }, "5")).toBe("Type how much is in one case."); expect(lineGap({ ...r, movement_kind: "no_inventory" }, "0.00")).toBe(""); expect(lineGap({ ...r, movement_kind: "no_inventory" }, "5.00")).toMatch(/has an amount/);
  expect(lineGap(r, "-12.50")).toMatch(/less than zero/); expect(lineGap({ ...r, movement_kind: "price_credit" }, "5")).toMatch(/more than zero/); expect(lineGap({ ...r, movement_kind: "physical_return", received_quantity: "-1" }, "5")).toMatch(/more than zero/);
  expect(lineGap({ ...r, movement_kind: "price_credit" }, "-5")).toBe("Pick the purchase this money is for."); expect(lineSays({ ...r, classification: "fee" }, [])).toBe("A fee, so it stays out of food cost.");
});
