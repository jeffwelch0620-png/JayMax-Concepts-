import React from "react";
import { STORE_CODES, STORE_TITLES } from "../lib/bulkCountSheet";
import { buildCount, unitKeys } from "../lib/nightCount";
import { walkthroughFlows } from "../lib/prepTracks";

// The nightly count on paper, in the order it's walked (Jeff 2026-12-23): one block for each area, an item in every
// place it's kept, and the container the app starts it in, so the numbers go straight into the screen. Shown only when
// printing; see .count-print-sheet in index.css.
export function CountWalkPaper({ rid, setup }) {
  if (!setup?.zoneLayout) return null;
  const code = STORE_CODES[rid], flows = setup.tracks ? walkthroughFlows(rid).filter(f => setup.products.some(p => setup.tracks[p.product_id] === f)) : [null];
  const { rows, areas } = flows.length ? buildCount({ code, flows, setup }) : { rows: [], areas: [] }, box = (line, b) => {
    // Only a container every tablet starts on is printed; one that this computer remembers isn't, because the tablet may be on another.
    const sure = b.own || line.profiles.length === 1, unit = sure ? line.profiles.find(u => u.id === b.start)?.source_unit : "", parts = unit ? unitKeys(unit) === "fraction" : line.profiles.some(u => unitKeys(u.source_unit) === "fraction");
    return <><td>_____ {unit ? <small>{unit}</small> : <small>of ____________ (container)</small>}</td><td className="cps-center">{parts ? "0   ¼   ½   ¾" : "—"}</td></>; };
  return <div className="count-print-sheet hidden print:block" aria-hidden="true" data-testid="count-walk-paper">
    <div className="cps-title">{STORE_TITLES[code] || ""} | NIGHTLY COUNT</div>
    <div className="cps-info"><span><b>Date</b> ____/____/______</span><span><b>Counted by</b> ____________________</span><span><b>Time</b> ________</span></div>
    <p className="cps-how">Walk the areas in order. Write a number in every box, 0 if there's none there. An item kept in two places is on the list twice, and the app adds them up. Circle the part left in an opened container.</p>
    <table className="cps-table"><thead><tr><th>Item</th><th>How many</th><th>Part of one<br /><small>circle one</small></th><th>Oldest made<br /><small>label date</small></th><th>Low?</th></tr></thead>
      <tbody>{areas.flatMap(area => [<tr key={area} className="cps-section"><td colSpan={5}>{area.toUpperCase()}</td></tr>, ...rows.filter(r => r.area === area).map(r => r.boxes.length ? r.boxes.map(b => <tr key={b.key}><td><b>{r.line.name}</b>{b.label !== area && b.label !== "On the line" && <small> ({b.label.toLowerCase()})</small>}</td>{box(r.line, b)}<td className="cps-center">___/___</td><td className="cps-center">[ &nbsp; ]</td></tr>)
        : <tr key={r.line.id}><td><b>{r.line.name}</b></td><td colSpan={4}>No area set yet</td></tr>)])}</tbody></table>
    <div className="cps-lines"><b>THROWN OUT (item · amount · made date · why)</b><div /><div /></div>
    <div className="cps-lines"><b>ANYTHING PREP SHOULD KNOW</b><div /><div /></div>
    <p className="cps-foot">Paper backup for the app count: enter the same numbers in the app.</p>
  </div>;
}
