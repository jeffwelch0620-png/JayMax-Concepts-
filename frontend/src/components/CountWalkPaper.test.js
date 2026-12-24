import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { CountWalkPaper } from "./CountWalkPaper";

// The printed walk, on invented items.
const unit = (id, source_unit, size) => ({ id: `u-${id}-${source_unit}`, product_version_id: `v-${id}`, source_unit, base_units_per_source_unit: size });
const setup = { products: [["gp", "Chopped green pepper"], ["rib", "Ribeye 14 oz"], ["cuc", "Sliced cucumbers"]].map(([id, name]) => ({ id: `v-${id}`, product_id: id, name, base_unit: "lb" })), tracks: { gp: "bulk", rib: "bulk", cuc: "daily" },
  profiles: [unit("gp", "bucket", "17.5"), unit("gp", "third pan", "2.5"), unit("rib", "each", "1"), unit("cuc", "quarter pan", "2"), unit("cuc", "third pan", "3")],
  zoneLayout: { header: { id: "l" }, zones: [{ zone_code: "backup", name: "Backup", product_ids: ["gp"] }, { zone_code: "walk-in", name: "Walk-in", product_ids: ["gp", "cuc"] }, { zone_code: "line", name: "Line", product_ids: ["gp", "rib"] }] } };

test("each place says which it is, and only a container every tablet starts on is printed", async () => {
  global.IS_REACT_ACT_ENVIRONMENT = true; window.localStorage.setItem("jm.zoneUnit.cuc.walk-in", "u-cuc-third pan");
  const container = document.createElement("div"), root = createRoot(container); await act(async () => root.render(<CountWalkPaper rid="berts" setup={setup} />));
  const lines = [...container.querySelectorAll("tbody tr")].map(r => [...r.querySelectorAll("td")].slice(0, 3).map(d => d.textContent.trim()).join(" | "));
  expect(lines).toEqual(["WALK-IN COOLER", "Green pepper, chopped (backup) | _____ bucket | 0   ¼   ½   ¾", "Green pepper, chopped (walk-in) | _____ bucket | 0   ¼   ½   ¾", "Sliced cucumbers | _____ of ____________ (container) | 0   ¼   ½   ¾",
    "LINE", "Green pepper, chopped | _____ third pan | 0   ¼   ½   ¾", "Ribeye, cut (14 oz) (walk-in and line) | _____ each | —"]);
  await act(async () => root.unmount()); window.localStorage.clear();
});
