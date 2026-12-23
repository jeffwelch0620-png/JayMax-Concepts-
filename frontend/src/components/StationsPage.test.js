import React from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { countServer, cid } from "../testFixtures/countServer";
import { page } from "../testFixtures/page";
import { StationsPage } from "./StationsPage";
jest.mock("../lib/api");
let server, p; const day = todayISO(), gm = { role: "manager", position: "GM" };
beforeEach(() => { server = countServer({ store: "berts", day }); Object.entries(server).forEach(([k, f]) => typeof f === "function" && api[k]?.mockImplementation?.(f)); p = page(); });
afterEach(() => p.close());
const show = (user = gm) => p.show(<StationsPage rid="berts" user={user} />), at = code => p.all(`station-${code}`)[0].textContent, name = n => [...p.box.querySelectorAll("button")].find(b => b.textContent.startsWith(n)).textContent;

test("what ran short comes first, then who is where, with anyone still on from another day pointed out", async () => {
  await show(); expect([...p.box.querySelectorAll("section")].map(s => s.getAttribute("aria-label")).slice(0, 2)).toEqual(["Ran short today", "Who is where"]); expect(p.text()).toContain("Sample diced onion: 2 third pan short"); expect(p.text()).toContain("Case was opened yesterday");
  expect(at("GRL")).toContain("Sample cook"); expect(at("PZA")).toContain("Still on from"); expect(at("SLD")).toContain("Nobody");
});
test("tap a name, then a station: it moves once, and ending a shift says so", async () => {
  await show(); await p.press(name("Sample prep lead")); await p.press("Prep"); expect(at("PRP")).toContain("Sample prep lead"); expect(p.text()).toContain("Sample prep lead is on Prep.");
  await p.press(name("Sample prep lead")); expect(p.button("Prep").disabled).toBe(true); await p.press("End shift"); expect(server.state.sent.at(-1)[1]).toEqual({ staff_member_id: cid(91), station_code: null, reason: "shift_end" }); expect(at("PRP")).toContain("Nobody");
});
test("a move whose answer was lost shows on the board that is read next, and isn't made twice", async () => {
  await show(); server.state.lose.push("move"); await p.press(name("Sample prep lead")); await p.press("Prep"); expect(p.text()).toContain("No answer came back"); expect(at("PRP")).toContain("Sample prep lead"); expect(server.state.open.filter(o => o.staff_member_id === cid(91))).toHaveLength(1);
});
test("only a shift leader and up moves people, and only a kitchen manager and up picks an item's station", async () => {
  await show({ role: "manager", position: "FOHM" }); expect(p.button(name("Sample prep lead")).disabled).toBe(true); expect(p.text()).toContain("A BOH shift leader or a kitchen manager moves people"); expect(p.field("Station that makes Sample ranch").disabled).toBe(true);
  await show({ role: "manager", position: "SL-BOH" }); expect(p.button(name("Sample prep lead")).disabled).toBe(false); expect(p.field("Station that makes Sample ranch").disabled).toBe(true);
  await show(gm); expect(p.text()).toContain("Which station makes each item: 1 not set"); await p.type("Station that makes Sample bar cucumbers", "SLD"); expect(server.state.defaults[cid(13)]).toBe("SLD"); expect(p.text()).not.toContain("not set1");
});
test("a refusal is shown with the board as it is", async () => { await show(); api.moveStation.mockRejectedValueOnce(Object.assign(new Error("x"), { response: { status: 403, data: { detail: "Accepting staff work needs a BOH Shift Leader or above" } } })); await p.press(name("Sample prep lead")); await p.press("Prep"); expect(p.text()).toContain("needs a BOH Shift Leader or above"); expect(at("PRP")).toContain("Nobody"); });
test("a board for another store is never shown", async () => { api.stationBoard.mockResolvedValue({ ...(await server.stationBoard()), store_id: "rudds" }); await show(); expect(p.text()).toContain("another store or day"); expect(p.text()).not.toContain("Sample cook"); });
test("someone still on from another day is put on the same station for today in one tap", async () => {
  await show(); await p.press(name("Sample pizza cook")); await p.press("Pizza, today too"); expect(server.state.sent.slice(-2).map(([, b]) => [b.station_code, b.reason])).toEqual([[null, "shift_end"], ["PZA", "moved"]]); expect(at("PZA")).not.toContain("Still on from"); expect(p.text()).toContain("Sample pizza cook is on Pizza today.");
});
