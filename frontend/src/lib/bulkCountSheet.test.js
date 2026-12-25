import { SHEET, storeSheet, startUnit, paperLabels } from "./bulkCountSheet";

const line = name => SHEET.flatMap(s => s.items).filter(i => i.name === name);

test("backup is counted in buckets for the items Jeff named (Dec 20), with partials", () => {
  for (const name of ["Ranch", "Pizza sauce", "Spaghetti meat sauce", "Mac sauce", "Green pepper, chopped", "Green pepper, sliced",
    "White onion, chopped", "Red onion, sliced", "Spaghetti, cooked", "Linguine, cooked", "Cavatappi, cooked", "Pork, pulled"]) {
    const items = line(name);
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) { expect(i.bulkUnits).toContain("bucket"); expect(i.partial).toBe(true); }
  }
  // Deli meats stay in bags. (Burger onion rounds are outside the rule; their paper label is unchanged.)
  for (const name of ["Ham, deli-sliced", "Ham, diced", "Corned beef, deli-sliced", "Turkey, deli-sliced"]) expect(line(name)[0].bulkUnits).not.toContain("bucket");
});

test("pizza sauce is one batch per bucket, named per store; rounds are backed up in an 8-qt Cambro (Jeff, Dec 20)", () => {
  const sauce = code => storeSheet(code).flatMap(s => s.items).find(i => i.name === "Pizza sauce");
  expect(sauce("BRT").bulk).toBe("5-gal bucket = 1 batch (10 qt)");
  expect(sauce("RUD").bulk).toBe("5-gal bucket = 1 batch (12 qt)");
  expect(line("Mac sauce")[0].bulk).toBe("5-gal bucket = 20 qt");
  for (const i of line("Pork, pulled")) expect(i.bulk).toBe("5-gal bucket = 20 lb");
  const rounds = line("Red onion, rounds")[0];
  expect(rounds.bulk).toBe("8-qt Cambro"); expect(rounds.bulkUnits).not.toContain("bucket");
});

test("red onion rounds start on the deep 1/6 pan, not the 8 lb third pan (Jeff, Dec 23)", () => {
  const rounds = line("Red onion, rounds")[0];
  expect(rounds.pan).toBe("1/6 pan deep");
  const profiles = [
    { id: "third", source_unit: "third pan", base_units_per_source_unit: "8" },
    { id: "lb", source_unit: "lb", base_units_per_source_unit: "1" },
    { id: "deep", source_unit: "sixth pan deep", base_units_per_source_unit: "1.5" }];
  expect(startUnit(profiles, rounds.panUnits)).toBe("deep");
  expect(paperLabels({ ...rounds, product: { product_id: "p" } }, profiles).pan).toBe("1/6 pan deep");
  // Without a deep 1/6 pan set up, the line falls back to pounds, never to the third pan.
  expect(startUnit(profiles.filter(p => p.id !== "deep"), rounds.panUnits)).toBe("lb");
  // Sliced red onion keeps its third pan.
  expect(line("Red onion, sliced")[0].panUnits).toEqual(["third pan"]);
});
