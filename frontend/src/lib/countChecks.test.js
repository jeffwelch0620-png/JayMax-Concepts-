import { baseText, checkText } from "./countChecks";

test("what was asked reads as a sentence, in the units people use", () => {
  const c = { name: "Invented sauce", counted: "1664", compared_with: "464", base_unit: "fl_oz", asked: "last", answer: "right" };
  expect(checkText(c)).toBe("Invented sauce: 52 qt counted, and the last count was 14.5 qt. Marked as right.");
  expect(checkText({ ...c, asked: "par", base_unit: "lb", counted: "40", compared_with: "7.5" })).toBe("Invented sauce: 40 lb counted, more than double the par of 7.5 lb. Marked as right.");
  expect(checkText({ name: "Invented sauce", asked: "unit", source_unit: "bucket", counted: "35", base_unit: "lb", answer: "right" })).toBe("Invented sauce: counted as full buckets on the line. Marked as right.");
  expect(checkText({ ...c, asked: "possible", compared_with: "976", answer: "delivery_missing" })).toBe("Invented sauce: 52 qt counted, and there could be 30.5 qt at most. They said a delivery isn't in the app.");
  expect(checkText({ ...c, asked: "possible", compared_with: "976", answer: null })).toBe("Invented sauce: 52 qt counted, and there could be 30.5 qt at most. Nobody was asked.");
  expect([baseText("8", "fl_oz"), baseText(3, "each"), baseText("2.005", "")]).toEqual(["8 fl oz", "3 each", "2.01"]);
});
