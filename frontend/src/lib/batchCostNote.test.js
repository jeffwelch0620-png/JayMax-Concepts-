import { batchCostNote } from "./calc";

// The message after a batch is finished ends with what the batch cost, for logins that are sent a cost.
test("a finished batch's message carries its cost", () => {
  expect(batchCostNote({ totalCost: 1.54 })).toBe(" ($1.54)");
});
test("a login that is sent no cost gets no amount, not $0.00", () => {
  expect(batchCostNote({ totalCost: null })).toBe("");
  expect(batchCostNote(undefined)).toBe("");
});
