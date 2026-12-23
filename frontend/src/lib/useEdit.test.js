import { failedText, untouched, within } from "./useEdit";
const answer = (status, detail, more) => Object.assign(new Error(detail), { response: { status, data: { detail } }, part: "the par", done: [], ...more });
test("only a clear no unlocks what was typed", () => {
  expect(untouched(answer(409, "Changed"))).toBe(true); expect(untouched(answer(409, "Changed", { done: ["the item"] }))).toBe(false); expect(untouched(answer(502, "Bad gateway"))).toBe(false); expect(untouched(Object.assign(new Error("Network Error"), { part: "the par", done: [] }))).toBe(false); expect(untouched(Object.assign(new Error("Taken"), { part: "the item", done: [], told: true }))).toBe(true); expect(untouched(Object.assign(new Error("Request aborted"), { part: "the item", done: [], told: false }))).toBe(false);
  expect(failedText(answer(409, "Changed"))).toBe("Changed."); expect(failedText(answer(409, "Changed"), true)).toContain("Press Save again"); expect(failedText(answer(502, "x", { done: ["the item"] }))).toContain("Saved so far: the item.");
});
test("a call that never answers ends", async () => { await expect(within(new Promise(() => {}), 5)).rejects.toThrow("No answer came back"); await expect(within(Promise.resolve(3), 5)).resolves.toBe(3); });
