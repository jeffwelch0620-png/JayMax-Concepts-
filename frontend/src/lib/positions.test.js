import { POSITIONS, canReviewWaste, canSeeAnalytics } from "./positions";

// Mirrors backend/positions.py see_analytics (Jeff 2026-11-06, 2026-11-19): the General Manager and above, and the Auditor.
test("analytics is for the General Manager and above, and the Auditor", () => {
  const seen = POSITIONS.filter(p => canSeeAnalytics({ role: p.role, position: p.code })).map(p => p.code);
  expect(seen).toEqual(["OWN", "OPS", "GM", "AUD"]);
});

test("a login with no position keeps its access class", () => {
  expect(canSeeAnalytics({ role: "owner" })).toBe(true);
  expect(canSeeAnalytics({ role: "manager" })).toBe(false);
  expect(canSeeAnalytics({ role: "manager", position: "OWN" })).toBe(false); // position and access class disagree
  expect(canSeeAnalytics(null)).toBe(false);
});

// Mirrors backend/positions.py review_waste.
test("waste reports are for a Kitchen or Prep Manager and above, or a manager with no position", () => {
  const allowed = POSITIONS.filter(p => canReviewWaste({ role: p.role, position: p.code })).map(p => p.code);
  expect(allowed).toEqual(["OWN", "OPS", "GM", "KM", "BPM"]);
  expect(canReviewWaste({ role: "manager" })).toBe(true);
  expect(canReviewWaste({ role: "staff" })).toBe(false);
  expect(canReviewWaste(null)).toBe(false);
});
