import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { noSalesReason, salesLinkDown } from "./noSales";
import { SalesLine } from "../components/StoreSales";
import { GroupAnalytics } from "../components/GroupAnalytics";
import { MenuPortions } from "../components/MenuPortions";
import * as api from "./api";

jest.mock("./api", () => ({ analyticsSummary: jest.fn(), menuPortions: jest.fn() }));

async function render(ui) {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(ui));
  return { container, done: async () => { await act(async () => root.unmount()); container.remove(); } };
}

const down = { available: false, reason: "link" }, sample = { available: false, reason: "sample_sales" }, none = { available: false };

test("only the two known reasons have words of their own", () => {
  expect(noSalesReason(down)).toMatch(/couldn't read toast sales/i);
  expect(noSalesReason(sample)).toMatch(/aren't linked here yet/i);
  for (const part of [none, undefined, { available: false, reason: "else" }]) expect(noSalesReason(part)).toBe("");
  expect([down, sample, none, undefined].map(salesLinkDown)).toEqual([true, false, false, false]);
});

test("a store card warns when the link is down, and says plainly when there are only sample sales", async () => {
  const { container, done } = await render(<><SalesLine sales={down} /><SalesLine sales={sample} /><SalesLine sales={none} /></>);
  try {
    const [a, b, c] = container.querySelectorAll("p");
    expect([a.getAttribute("role"), a.textContent]).toEqual(["alert", "Couldn't read Toast sales just now. Try again in a few minutes."]);
    expect([b.getAttribute("role"), b.textContent]).toEqual([null, "Real Toast sales aren't linked here yet."]);
    expect(c.textContent).toBe("Sales aren't set up for this store yet.");
    expect(container.textContent).not.toContain("$");
  } finally { await done(); }
});

test("the group overview says couldn't read for a link that is down, not that sales were never set up", async () => {
  api.analyticsSummary.mockResolvedValue({ start: "2026-12-16", end: "2026-12-22", stores: [
    { store_id: "berts", sales: down, waste: none, prep_vs_sales: down }, { store_id: "rudds", sales: sample, waste: none, prep_vs_sales: sample }] });
  const { container, done } = await render(<GroupAnalytics />);
  const text = id => container.querySelector(`[data-testid="${id}"]`).textContent;
  try {
    expect(text("group-store-berts")).toContain("Couldn't read Toast sales just now");
    expect(text("group-toast-berts")).toContain("Couldn't read");
    expect(text("group-gap-berts")).toContain("Couldn't read");
    expect(text("group-store-rudds")).toContain("Real Toast sales aren't linked here yet.");
    expect(text("group-toast-rudds")).toContain("Not linked");
  } finally { await done(); }
});

test("menu portions gives the reason instead of asking for a setup that is there", async () => {
  api.menuPortions.mockResolvedValue({ ...down, can_edit: true, store_id: "berts" });
  const { container, done } = await render(<MenuPortions rid="berts" />);
  try { expect(container.textContent).toContain("Couldn't read Toast sales just now"); } finally { await done(); }
});
