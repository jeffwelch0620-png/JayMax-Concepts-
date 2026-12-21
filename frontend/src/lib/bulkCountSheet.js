// The nightly Bulk count sheet (Jeff 2026-12-20: "Use format from those pdfs for form and tablet").
// Same sections, order, names and container labels as the Dec 17 paper drafts
// (bulk-prep/count-sheets-2026-12-17, from the master list count_items.json). Each line names the
// app's prepared item at each store and the containers to start on, by unit name, in order of
// preference; the conversions themselves stay in the item's verified units on the server.
// Labels are what the closers read on paper; they are text, not conversions.

export const STORE_CODES = { berts: "BRT", rudds: "RUD" };
export const STORE_TITLES = { BRT: "BERT'S HOMETOWN GRILL", RUD: "RUDD'S PIES & FRIES" };
export const COUNT_TIMES = ["Mon close (for Tue run)", "Thu close (for Fri run)", "Other / spot"];
// Zone names on the count layout that the sheet's columns read (case is ignored).
export const SHEET_ZONES = { backup: "backup", line: "line", held: "held at rudd's" };

const sauce = (bulk, pan) => ({ partial: true, bulkUnits: bulk, panUnits: pan });
const veg = { partial: true, bulkUnits: ["bucket", "bin"], panUnits: ["third pan", "lb"] };
const deli = (bag) => ({ partial: false, bulkUnits: [bag, "bag", "lb"], panUnits: ["sixth pan", "lb"] });

export const SHEET = [
  { title: "SAUCES & DRESSINGS", items: [
    { name: "Ranch", products: { BRT: "Ranch (Bert's)", RUD: "Ranch (Rudd's)" }, bulk: "5-gal bucket = 4 gal", pan: "1/6 pan deep", ...sauce(["bucket"], ["sixth pan deep", "sixth pan", "gal"]) },
    { name: "Pizza sauce", products: { BRT: "Pizza sauce (Bert's)", RUD: "Pizza sauce (Rudd's)" }, bulk: "5-gal bucket = 2 batches", pan: "1/2 pan", panNote: "~4 qt", ...sauce(["bucket", "batch"], ["half pan", "qt"]) },
    { name: "Spaghetti meat sauce", products: { BRT: "Spaghetti meat sauce" }, bulk: "5-gal bucket = 1 batch", pan: "1/2 pan", panNote: "~4 qt", ...sauce(["bucket", "batch"], ["half pan", "qt"]) },
    { name: "Mac sauce", products: { RUD: "Mac sauce" }, bulk: "6-qt warmer pan", pan: "pans on line", panNote: "quarters OK", ...sauce(["warmer pan", "qt"], ["warmer pan", "qt"]) },
    { name: "Tartar sauce", products: { BRT: "Tartar sauce" }, bulk: "bulk container", pan: "1/6 pan", ...sauce(["bulk container", "gal"], ["sixth pan", "gal"]) }] },
  { title: "VEGETABLES & ONIONS", items: [
    { name: "Green pepper, chopped", products: { BRT: "Chopped green pepper" }, bulk: "5-gal bucket = 17.5 lb", pan: "1/3 pan", panNote: "~2.5 lb", ...veg },
    { name: "Green pepper, sliced", products: { BRT: "Julienne peppers", RUD: "Julienne peppers (Rudd's)" }, bulk: "5-gal bucket / bin = 17.5 lb", pan: "1/3 pan", panNote: "~2.5 lb", ...veg },
    { name: "White onion, chopped", products: { BRT: "Chopped white onion" }, bulk: "5-gal bucket = 20 lb", pan: "1/3 pan", panNote: "~2.5 lb", ...veg },
    { name: "Red onion, sliced", products: { BRT: "Julienne red onion", RUD: "Julienne red onion (Rudd's)" }, bulk: "5-gal bucket / bin = 15 lb", pan: "1/3 pan", ...veg },
    { name: "Red onion, rounds", products: { BRT: "Sliced red onion", RUD: "Sliced red onion (Rudd's)" }, bulk: "5-gal bucket / bin", pan: "1/3 pan", ...veg },
    { name: "Onion, frizzled", products: { RUD: "Frizzled Onions" }, bulk: "bin", pan: "pans on line", ...veg, bulkUnits: ["bin", "batch", "lb"], panUnits: ["pan", "lb"] }] },
  { title: "PASTA (cooked)", items: [
    { name: "Spaghetti, cooked", products: { BRT: "Cooked spaghetti" }, bulk: "5-gal bucket = 1 batch", pan: "small bucket", panNote: "2 = 1 batch", partial: true, bulkUnits: ["bucket", "batch"], panUnits: ["small bucket", "qt"] },
    { name: "Linguine, cooked", products: { BRT: "Cooked linguine" }, bulk: "5-gal bucket = 1 batch", pan: "small bucket", panNote: "2 = 1 batch", partial: true, bulkUnits: ["bucket", "batch"], panUnits: ["small bucket", "qt"] },
    { name: "Cavatappi, cooked", products: { RUD: "Cooked cavatappi" }, bulk: "bin = 1 batch", pan: "pans on line", partial: true, bulkUnits: ["bin", "batch"], panUnits: ["pan", "batch"] }] },
  { title: { BRT: "STEAKS & CHOPS: COUNT EVERY PIECE (walk-in + line). NO PANS.", RUD: "MEATS" }, pieces: true, items: [
    { name: "Ribeye, cut (14 oz)", products: { BRT: "Ribeye 14 oz" }, pieces: true, pan: "steaks", panUnits: ["each"] },
    { name: "Sirloin, cut (8 oz)", products: { BRT: "Sirloin 8 oz" }, pieces: true, pan: "steaks", panUnits: ["each"] },
    { name: "Pork chops, cut (4 oz)", products: { BRT: "Pork chops" }, pieces: true, pan: "chops", panUnits: ["each"] }] },
  { title: { BRT: "OTHER MEATS", RUD: "MEATS" }, items: [
    { name: "Beef tips, trim", products: { BRT: "Beef tips" }, bulk: "bag (write lb)", pan: "1/6 pan", partial: false, bulkUnits: ["lb"], panUnits: ["sixth pan", "lb"] },
    { name: "Pork, pulled", products: { BRT: "Pulled pork" }, bulk: "bag / case (write lb)", pan: "1/2 pan", partial: false, bulkUnits: ["lb"], panUnits: ["half pan", "lb"] },
    { name: "Pork, pulled", products: { RUD: "Pulled pork (Rudd's)" }, bulk: "bag / case (write lb)", pan: "portions", panNote: "5 oz each", highlight: true, partial: false, bulkUnits: ["lb"], panUnits: ["portion", "lb"] },
    { name: "Ham, deli-sliced", products: { BRT: "Sliced deli ham", RUD: "Sliced deli ham (Rudd's)" }, bulk: "2-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("2-lb bag") },
    { name: "Ham, diced", products: { BRT: "Diced pizza ham", RUD: "Diced pizza ham (Rudd's)" }, bulk: "3-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("3-lb bag") },
    { name: "Corned beef, deli-sliced", products: { BRT: "Corned beef" }, bulk: "3-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("3-lb bag") },
    { name: "Turkey, deli-sliced", products: { BRT: "Sliced turkey" }, bulk: "2-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("2-lb bag") }] },
  { title: "SEASONING", items: [
    { name: "Meat seasoning", products: { BRT: "Meat seasoning" }, bulk: "backup container", pan: "shakers", partial: false, bulkUnits: ["backup container", "batch"], panUnits: ["shaker", "batch"] }] },
];

const fold = s => String(s || "").trim().toLowerCase();
export const sectionTitle = (section, code) => typeof section.title === "string" ? section.title : section.title[code];

// The store's sheet: its sections and lines in paper order (lines for this store only).
export function storeSheet(code) {
  return SHEET.map(s => ({ ...s, title: sectionTitle(s, code), items: s.items.filter(i => i.products[code]) })).filter(s => s.items.length);
}

// The sheet matched to the app's prepared items: each line gets the product it counts, and items
// the sheet does not list are returned apart, so they are still counted (a full count covers every item).
export function matchSheet(code, products) {
  const byName = new Map(products.map(p => [fold(p.name), p]));
  const used = new Set();
  const sections = storeSheet(code).map(s => ({ ...s, items: s.items.map(i => {
    const product = byName.get(fold(i.products[code])) || null;
    if (product) used.add(product.product_id);
    return { ...i, product };
  }) }));
  return { sections, others: products.filter(p => !used.has(p.product_id)) };
}

// The container to start a column on: the first preferred unit the item has, else its first unit.
export function startUnit(profiles, preferred = []) {
  for (const name of preferred) { const hit = profiles.find(u => fold(u.source_unit) === fold(name)); if (hit) return hit.id; }
  return profiles[0]?.id || "";
}

// Which sheet column a count zone feeds, from its name; null for any other zone.
export function sheetColumn(zoneName) {
  const name = fold(zoneName);
  return Object.keys(SHEET_ZONES).find(k => SHEET_ZONES[k] === name) || null;
}
