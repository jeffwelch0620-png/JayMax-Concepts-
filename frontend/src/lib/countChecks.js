// What a closer was asked about an odd number, in words (backend/prep_count_checks.py keeps it on the count).
const round = n => String(Math.round(Number(n) * 100) / 100);
// Base units as people say them: a sauce is quarts, not fluid ounces.
export function baseText(n, unit) {
  const quarts = unit === "fl_oz" && Number(n) >= 32;
  return quarts ? `${round(Number(n) / 32)} qt` : `${round(n)}${unit ? ` ${unit === "fl_oz" ? "fl oz" : unit}` : ""}`;
}
const ANSWERS = { right: "Marked as right", delivery_missing: "They said a delivery isn't in the app" };
export function checkText(c) {
  const saw = c.asked === "possible" ? `${baseText(c.counted, c.base_unit)} counted, and there could be ${baseText(c.compared_with, c.base_unit)} at most` : c.asked === "unit" ? `counted as full ${c.source_unit}s on the line` : `${baseText(c.counted, c.base_unit)} counted, ${c.asked === "par" ? "more than double the par of" : "and the last count was"} ${baseText(c.compared_with, c.base_unit)}`;
  return `${c.name}: ${saw}.${c.later ? " It was counted the next morning." : ""} ${ANSWERS[c.answer] || "Nobody was asked"}.`;
}
// The same, for whoever preps or orders from the count.
export const lookFirst = (c, store) => `Check before prep: ${checkText(store ? { ...c, name: `${c.name} for ${store}` } : c)}`;
