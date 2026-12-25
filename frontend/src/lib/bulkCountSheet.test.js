import { SHEET, storeSheet, startUnit, paperLabels, matchSheet, isPieceItem } from "./bulkCountSheet";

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

test("lines find their item by its master name or its older app name (Jeff, Dec 22 master names)", () => {
  const find = (code, products, line) => matchSheet(code, products).sections.flatMap(s => s.items).find(i => i.name === line).product;
  const old = [{ product_id: "a", name: "Julienne red onion" }, { product_id: "b", name: "Sliced red onion" }, { product_id: "c", name: "Julienne peppers" }, { product_id: "d", name: "Beef tips" }];
  const renamed = [{ product_id: "a", name: "Red onion, sliced" }, { product_id: "b", name: "Red onion, rounds" }, { product_id: "c", name: "Green pepper, sliced" }, { product_id: "d", name: "Beef tips, trim" }];
  for (const products of [old, renamed]) {
    expect(find("BRT", products, "Red onion, sliced").product_id).toBe("a");
    expect(find("BRT", products, "Red onion, rounds").product_id).toBe("b");
    expect(find("BRT", products, "Green pepper, sliced").product_id).toBe("c");
    expect(find("BRT", products, "Beef tips, trim").product_id).toBe("d");
    expect(matchSheet("BRT", products).others).toEqual([]);
  }
  // Rudd's own copies keep their own names, so they stay separate from the Bert's items made at Rudd's.
  const rudds = [{ product_id: "r1", name: "Red onion, sliced (Rudd's)" }, { product_id: "b1", name: "Red onion, sliced" }];
  expect(find("RUD", rudds, "Red onion, sliced").product_id).toBe("r1");
  expect(matchSheet("RUD", rudds).others.map(p => p.product_id)).toEqual(["b1"]);
  // Steaks still read as pieces by either name form.
  expect(isPieceItem("BRT", "Ribeye 14 oz")).toBe(isPieceItem("BRT", "ribeye 14 oz"));
});

test("beef tips backup is counted in 8 oz bags (Jeff, Dec 20)", () => {
  const tips = line("Beef tips, trim")[0];
  expect(tips.bulk).toBe("8-oz bag");
  const profiles = [{ id: "lb", source_unit: "lb", base_units_per_source_unit: "1" }, { id: "bag", source_unit: "bag", base_units_per_source_unit: "0.5" }];
  expect(startUnit(profiles, tips.bulkUnits)).toBe("bag");
  // With no bag unit set up, the count starts on lb and the paper says so, so 8 bags are never saved as 8 lb.
  const lbOnly = profiles.filter(p => p.id === "lb");
  expect(startUnit(lbOnly, tips.bulkUnits)).toBe("lb");
  expect(paperLabels({ ...tips, product: { product_id: "d" } }, lbOnly).bulk).toBe("write lb");
});
