import { DRAFT_MAX_AGE_MS, countDraft, countNight, draftOwner, keptNumbers, typed } from "./countDraft";
import * as api from "./api";

jest.mock("./api", () => ({ __esModule: true, currentStaffSession: jest.fn(), currentSession: jest.fn() }));
const TZ = "America/New_York";
beforeEach(() => window.localStorage.clear());

test("a count night runs from 6 AM to 6 AM at the store, so a close past midnight stays one night", () => {
  expect(countNight(TZ, new Date("2026-12-22T04:30:00Z"))).toBe("2026-12-21"); // 11:30 PM Dec 21
  expect(countNight(TZ, new Date("2026-12-22T05:20:00Z"))).toBe("2026-12-21"); // 12:20 AM Dec 22
  expect(countNight(TZ, new Date("2026-12-22T10:59:00Z"))).toBe("2026-12-21"); // 5:59 AM Dec 22
  expect(countNight(TZ, new Date("2026-12-22T11:00:00Z"))).toBe("2026-12-22"); // 6:00 AM Dec 22
  expect(countNight(TZ, new Date("2026-12-23T02:00:00Z"))).toBe("2026-12-22"); // 9 PM Dec 22
});

test("a draft belongs to the signed-in person, never to no one", () => {
  api.currentStaffSession.mockReturnValue({ token: "secret-token", staff_member_id: "m-1" });
  api.currentSession.mockReturnValue({ token: "other-token", user: { id: "usr_1" } });
  expect(draftOwner(true)).toBe("staff:m-1");
  expect(draftOwner(false)).toBe("login:usr_1");
  api.currentStaffSession.mockReturnValue(null); api.currentSession.mockReturnValue(null);
  expect(draftOwner(true)).toBeNull(); expect(draftOwner(false)).toBeNull();
  expect(countDraft({ rid: "berts", owner: null, flow: "zones:all", timezone: TZ })).toBeNull();
});

test("blanks are left out, so they come back blank and never as 0; typed zeros stay", () => {
  expect(typed({ a: "", b: "0", c: "1.5", d: false, e: true })).toEqual({ b: "0", c: "1.5", e: true });
  expect(keptNumbers({ a: "2", b: "", c: "x", d: 3, gone: "4" }, ["a", "b", "c", "d"])).toEqual({ a: "2" });
});

test("drafts past the backstop age are removed even on the same count night", () => {
  const at = new Date("2026-12-21T11:30:00Z"); // 6:30 AM Dec 21
  const one = countDraft({ rid: "berts", owner: "staff:m-1", flow: "zones:all", timezone: TZ, now: at });
  one.write({ values: { "a|b": "1" } }, at);
  const later = new Date(at.getTime() + DRAFT_MAX_AGE_MS - 60000); // 10:29 PM Dec 21, same night
  expect(countDraft({ rid: "berts", owner: "staff:m-1", flow: "zones:all", timezone: TZ, now: later }).read()).toEqual({ values: { "a|b": "1" } });
  const stored = Object.keys(window.localStorage); expect(stored).toHaveLength(1);
  // Same night by the 6 AM rule but written more than 16 hours earlier.
  window.localStorage.setItem(stored[0], JSON.stringify({ savedAt: at.getTime() - 3600000, fields: { values: {} } }));
  expect(countDraft({ rid: "berts", owner: "staff:m-1", flow: "zones:all", timezone: TZ, now: later }).read()).toBeNull();
  expect(Object.keys(window.localStorage)).toEqual([]);
});
