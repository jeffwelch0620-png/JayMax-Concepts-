import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { IncomingBulk } from "./IncomingBulk";
import * as api from "../lib/api";

// Invented names only. The accept form and the manifest come from BulkSupply's RequestCard.
jest.mock("../lib/api", () => ({ __esModule: true, bulkSupply: jest.fn(), signBulkStep: jest.fn(), bulkManifestPdf: jest.fn() }));
const DAY = "2026-12-22";
const line = { ordinal: 1, product_id: "p1", name: "TEST Chili", base_unit: "lb", requested_base_quantity: "18", sent_base_quantity: "15", held_base_quantity: "0",
  packaging: "3 bags", accepted_base_quantity: null, shortfall_base_quantity: null };
const request = (changes = {}) => ({ id: "req-today", store_id: "berts", maker_store_id: "rudds", run_date: DAY, kind: "scheduled", status: "sent",
  events: [{ action: "fulfill", handoff: "delivery" }], lines: [line], ...changes });
const supply = requests => ({ store_id: "berts", maker_store_id: "rudds", makes_for: [], open_shortfalls: [], requests });
let root, container;
const render = (props = {}) => act(async () => root.render(<IncomingBulk rid="berts" day={DAY} readApi={api} {...props}/>));
const button = text => [...container.querySelectorAll("button")].find(b => b.textContent === text);
const click = el => act(async () => el.click());
async function input(label, value) {
  const el = container.querySelector(`[aria-label="${label}"]`);
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true; Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => "stable-key" } });
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

test("Bert's sees the day's delivery and an older one still waiting, with Accept delivery and the manifest", async () => {
  api.bulkSupply.mockResolvedValue(supply([request(), request({ id: "req-waiting", run_date: "2026-12-19" }),
    request({ id: "req-old", run_date: "2026-12-16", status: "accepted" }), request({ id: "req-later", run_date: "2026-12-26", status: "requested", events: [] })]));
  await render();
  expect(api.bulkSupply).toHaveBeenCalledWith("berts", "2026-12-15");
  const cards = [...container.querySelectorAll('[data-testid="bulk-request"]')].map(c => c.textContent);
  expect(cards.length).toBe(2);
  expect(cards[0]).toContain(`Bulk run ${DAY}`); expect(cards[1]).toContain("Bulk run 2026-12-19");
  expect(container.textContent).toContain("Incoming Bulk from Rudd's");
  expect([...container.querySelectorAll("button")].filter(b => b.textContent === "Accept delivery").length).toBe(2);
  expect([...container.querySelectorAll("button")].filter(b => b.textContent === "Download manifest (PDF)").length).toBe(2);
});

test("accepting a delivery on arrival uses the existing accept step, then reloads", async () => {
  api.bulkSupply.mockResolvedValueOnce(supply([request()])).mockResolvedValueOnce(supply([request({ status: "accepted" })]));
  api.signBulkStep.mockResolvedValue({ request: { id: "req-today" } });
  await render();
  await click(button("Accept delivery"));
  await input("Bulk sign-off note", "Invented GM checked it in");
  await click(button("Accept delivery"));
  expect(api.signBulkStep).toHaveBeenCalledWith("berts", "req-today", { action: "accept", note: "Invented GM checked it in", lines: [{ ordinal: 1, base_quantity: "15" }] }, "stable-key");
  expect(api.bulkSupply).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("Accepted");
  expect(button("Accept delivery")).toBeUndefined();
});

test("no delivery for the day says so", async () => {
  api.bulkSupply.mockResolvedValue(supply([request({ run_date: "2026-12-19", status: "accepted" })]));
  await render();
  expect(container.textContent).toContain("No Bulk delivery for this day.");
});

test("Rudd's makes its own Bulk: nothing is shown and nothing is read", async () => {
  await render({ rid: "rudds" });
  expect(container.innerHTML).toBe("");
  expect(api.bulkSupply).not.toHaveBeenCalled();
});

test("a late answer for an earlier day never replaces the selected day", async () => {
  let resolve; api.bulkSupply.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  await render();
  api.bulkSupply.mockResolvedValueOnce(supply([]));
  await render({ day: "2026-12-23" });
  await act(async () => resolve(supply([request({ run_date: "2026-12-23", id: "stale" })])));
  expect(container.textContent).toContain("No Bulk delivery for this day.");
  expect(container.querySelector('[data-testid="bulk-request"]')).toBeNull();
});

test("a read error is shown", async () => {
  api.bulkSupply.mockRejectedValue({ response: { data: { detail: "Location access denied" } } });
  await render();
  expect(container.querySelector('[role="alert"]').textContent).toBe("Location access denied");
});
