// The nightly Bulk count sheet (Jeff 2026-12-20: "Use format from those pdfs for form and tablet").
// Same sections, order, names and container labels as the Dec 17 paper drafts
// (bulk-prep/count-sheets-2026-12-17, from the master list count_items.json). Each line names the
// app's prepared item at each store and, by unit name, the app units that ARE the paper's containers
// (bulkUnits for the bulk column, panUnits for the line). When an item has none of them, the screen
// and the paper both name the unit the app counts in instead, so copied numbers mean the same thing.
// The conversions themselves stay in the item's verified units on the server.
// Backup containers (Jeff 2026-12-20): "Spaghetti Sauce, Ranch Dressing, Mac Sauce, All Chopped or
// Julienned Produce except Burger Onion (Rounds), Pulled Pork, Pizza Sauce and Pastas are all in Buckets
// for Backup." So those lines count backup in buckets, with partials.
// Jeff 2026-12-20, rules from here forward: mac sauce bucket 20 qt; pizza sauce one batch per bucket
// (Rudd's 12 qt, Bert's 10 qt); pulled pork bucket 20 lb; burger onion rounds backup in an 8-qt Cambro.

export const STORE_CODES = { berts: "BRT", rudds: "RUD" };
export const STORE_TITLES = { BRT: "BERT'S HOMETOWN GRILL", RUD: "RUDD'S PIES & FRIES" };
export const COUNT_TIMES = ["Mon close (for Tue run)", "Thu close (for Fri run)", "Other / spot"];
// Zone names on the count layout that the sheet's columns read (case is ignored).
export const SHEET_ZONES = { backup: "backup", line: "line", held: "held at rudd's" };

const sauce = (bulk, pan) => ({ partial: true, bulkUnits: bulk, panUnits: pan });
const veg = { partial: true, bulkUnits: ["bucket", "bin"], panUnits: ["third pan"] };
const deli = (bag) => ({ partial: false, bulkUnits: [bag], panUnits: ["sixth pan"] });

export const SHEET = [
  { title: "SAUCES & DRESSINGS", items: [
    { name: "Ranch", products: { BRT: "Ranch (Bert's)", RUD: "Ranch (Rudd's)" }, bulk: "5-gal bucket = 4 gal", pan: "1/6 pan deep", ...sauce(["bucket"], ["sixth pan deep", "sixth pan"]) },
    { name: "Pizza sauce", products: { BRT: "Pizza sauce (Bert's)", RUD: "Pizza sauce (Rudd's)" }, bulk: { BRT: "5-gal bucket = 1 batch (10 qt)", RUD: "5-gal bucket = 1 batch (12 qt)" }, pan: "1/2 pan", panNote: "~4 qt", ...sauce(["bucket"], ["half pan"]) },
    { name: "Spaghetti meat sauce", products: { BRT: "Spaghetti meat sauce" }, bulk: "5-gal bucket = 1 batch", pan: "1/2 pan", panNote: "~4 qt", ...sauce(["bucket"], ["half pan"]) },
    { name: "Mac sauce", products: { RUD: "Mac sauce" }, bulk: "5-gal bucket = 20 qt", pan: "pans on line", panNote: "quarters OK", ...sauce(["bucket"], ["warmer pan", "pan"]) },
    { name: "Tartar sauce", products: { BRT: "Tartar sauce" }, bulk: "bulk container", pan: "1/6 pan", ...sauce(["bulk container", "container"], ["sixth pan"]) }] },
  { title: "VEGETABLES & ONIONS", items: [
    { name: "Green pepper, chopped", products: { BRT: "Chopped green pepper" }, bulk: "5-gal bucket = 17.5 lb", pan: "1/3 pan", panNote: "~2.5 lb", ...veg },
    { name: "Green pepper, sliced", products: { BRT: ["Green pepper, sliced", "Julienne peppers"], RUD: ["Green pepper, sliced (Rudd's)", "Julienne peppers (Rudd's)"] }, bulk: "5-gal bucket / bin = 17.5 lb", pan: "1/3 pan", panNote: "~2.5 lb", ...veg },
    { name: "White onion, chopped", products: { BRT: "Chopped white onion" }, bulk: "5-gal bucket = 20 lb", pan: "1/3 pan", panNote: "~2.5 lb", ...veg },
    { name: "Red onion, sliced", products: { BRT: ["Red onion, sliced", "Julienne red onion"], RUD: ["Red onion, sliced (Rudd's)", "Julienne red onion (Rudd's)"] }, bulk: "5-gal bucket / bin = 15 lb", pan: "1/3 pan", ...veg },
    // Rounds sit in deep 1/6 pans on the line (Jeff 2026-12-23), so the line starts on that pan, not the 8 lb third pan.
    { name: "Red onion, rounds", products: { BRT: ["Red onion, rounds", "Sliced red onion"], RUD: ["Red onion, rounds (Rudd's)", "Sliced red onion (Rudd's)"] }, bulk: "8-qt Cambro", pan: "1/6 pan deep", ...veg, bulkUnits: ["8-qt cambro", "cambro"], panUnits: ["sixth pan deep", "sixth pan"] },
    { name: "Onion, frizzled", products: { RUD: "Frizzled Onions" }, bulk: "bin", pan: "pans on line", ...veg, bulkUnits: ["bin"], panUnits: ["pan"] }] },
  { title: "PASTA (cooked)", items: [
    { name: "Spaghetti, cooked", products: { BRT: "Cooked spaghetti" }, bulk: "5-gal bucket = 1 batch", pan: "small bucket", panNote: "2 = 1 batch", partial: true, bulkUnits: ["bucket"], panUnits: ["small bucket"] },
    { name: "Linguine, cooked", products: { BRT: "Cooked linguine" }, bulk: "5-gal bucket = 1 batch", pan: "small bucket", panNote: "2 = 1 batch", partial: true, bulkUnits: ["bucket"], panUnits: ["small bucket"] },
    { name: "Cavatappi, cooked", products: { RUD: "Cooked cavatappi" }, bulk: "5-gal bucket", pan: "pans on line", partial: true, bulkUnits: ["bucket"], panUnits: ["pan"] }] },
  { title: { BRT: "STEAKS & CHOPS: COUNT EVERY PIECE (walk-in + line). NO PANS.", RUD: "MEATS" }, pieces: true, items: [
    { name: "Ribeye, cut (14 oz)", products: { BRT: "Ribeye 14 oz" }, pieces: true, pan: "steaks", panUnits: ["each"] },
    { name: "Sirloin, cut (8 oz)", products: { BRT: "Sirloin 8 oz" }, pieces: true, pan: "steaks", panUnits: ["each"] },
    { name: "Pork chops, cut (4 oz)", products: { BRT: "Pork chops" }, pieces: true, pan: "chops", panUnits: ["each"] }] },
  { title: { BRT: "OTHER MEATS", RUD: "MEATS" }, items: [
    // Tips are bagged 8 oz raw (Jeff 2026-12-20; the app has an 8 oz "bag" unit), so backup is counted in bags.
    { name: "Beef tips, trim", products: { BRT: ["Beef tips, trim", "Beef tips"] }, bulk: "8-oz bag", pan: "1/6 pan", partial: false, bulkUnits: ["bag", "lb"], panUnits: ["sixth pan"] },
    { name: "Pork, pulled", products: { BRT: "Pulled pork" }, bulk: "5-gal bucket = 20 lb", pan: "1/2 pan", partial: true, bulkUnits: ["bucket"], panUnits: ["half pan"] },
    { name: "Pork, pulled", products: { RUD: "Pulled pork (Rudd's)" }, bulk: "5-gal bucket = 20 lb", pan: "portions", panNote: "5 oz each", highlight: true, partial: true, bulkUnits: ["bucket"], panUnits: ["portion"] },
    { name: "Ham, deli-sliced", products: { BRT: "Sliced deli ham", RUD: "Sliced deli ham (Rudd's)" }, bulk: "2-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("2-lb bag") },
    { name: "Ham, diced", products: { BRT: "Diced pizza ham", RUD: "Diced pizza ham (Rudd's)" }, bulk: "3-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("3-lb bag") },
    { name: "Corned beef, deli-sliced", products: { BRT: "Corned beef" }, bulk: "3-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("3-lb bag") },
    { name: "Turkey, deli-sliced", products: { BRT: "Sliced turkey" }, bulk: "2-lb bag", pan: "1/6 pan", panNote: "~1.5 lb", ...deli("2-lb bag") }] },
  { title: "SEASONING", items: [
    { name: "Meat seasoning", products: { BRT: "Meat seasoning" }, bulk: "backup container", pan: "shakers", partial: false, bulkUnits: ["backup container", "container"], panUnits: ["shaker"] }] },
];

const fold = s => String(s || "").trim().toLowerCase();
// The app item a line counts at a store, by name. A line can list its master name first and the
// item's older app name after it (Jeff 2026-12-22, master names from rules/item-names.csv), so the
// sheet keeps working before and after the items are renamed on the server.
export const productNames = (item, code) => [].concat(item.products[code] || []);
// Steaks and chops are counted and cut one by one (Jeff 2026-12-21: "Steaks and chops are individual"), so
// the Bulk prep sheet shows them in pieces, not batches.
export const isPieceItem = (code, name) => SHEET.some(sec => sec.items.some(i => i.pieces && productNames(i, code).some(n => fold(n) === fold(name))));
export const sectionTitle = (section, code) => typeof section.title === "string" ? section.title : section.title[code];

// The store's sheet: its sections and lines in paper order (lines for this store only).
export function storeSheet(code) {
  const forStore = i => (i.bulk && typeof i.bulk === "object" ? { ...i, bulk: i.bulk[code] } : i);
  return SHEET.map(s => ({ ...s, title: sectionTitle(s, code), items: s.items.filter(i => i.products[code]).map(forStore) })).filter(s => s.items.length);
}

// The sheet matched to the app's prepared items: each line gets the product it counts, and items
// the sheet does not list are returned apart, so they are still counted (a full count covers every item).
export function matchSheet(code, products) {
  const byName = new Map(products.map(p => [fold(p.name), p]));
  const used = new Set();
  const sections = storeSheet(code).map(s => ({ ...s, items: s.items.map(i => {
    const product = productNames(i, code).map(n => byName.get(fold(n))).find(Boolean) || null;
    if (product) used.add(product.product_id);
    return { ...i, product };
  }) }));
  return { sections, others: products.filter(p => !used.has(p.product_id)) };
}

// The container to start a column on: the paper's container if the item has it, else its base unit
// (factor 1), else its first unit.
export function startUnit(profiles, preferred = []) {
  for (const name of preferred) { const hit = profiles.find(u => fold(u.source_unit) === fold(name)); if (hit) return hit.id; }
  return (profiles.find(u => Number(u.base_units_per_source_unit) === 1) || profiles[0])?.id || "";
}

// Which sheet column a count zone feeds, from its name; null for any other zone.
// The cooler is where the paper's bulk backup is kept (Jeff 2026-12-23: the count walks the cooler, then the line).
export const COOLER = "Walk-in cooler";
// Area names are typed by a manager, so "Walk In Cooler" and "Walk-in cooler" are the same place.
export const areaKey = name => fold(name).replace(/[-\s]+/g, " ");
export function sheetColumn(zoneName) {
  const name = areaKey(zoneName) === areaKey(COOLER) ? SHEET_ZONES.backup : areaKey(zoneName);
  return Object.keys(SHEET_ZONES).find(k => areaKey(SHEET_ZONES[k]) === name) || null;
}
// Whether stock is kept in an area in the paper's backup containers. Anywhere else (a station, a shelf below the bar)
// nobody has said what it's kept in, so the app doesn't guess a full bucket.
const STORAGE = ["walk in", "walk in freezer", "freezer", "dry stock", "dry storage"];
export const isStorage = zoneName => { const column = sheetColumn(zoneName); return column ? column !== "line" : STORAGE.includes(areaKey(zoneName)); };

// Whether an item has a container the paper names for a column. When it has none, the app counts
// that column in another unit, so the paper must name that unit too (or the numbers copied from
// paper would be read in the wrong unit).
export function hasUnit(profiles, preferred = []) {
  return preferred.some(name => profiles.some(u => fold(u.source_unit) === fold(name)));
}

// Paper labels for one line, from the units the app will actually start on for this item.
export function paperLabels(line, profiles) {
  if (!line.product || !profiles.length) return { bulk: line.bulk, pan: line.pan, panNote: line.panNote, changed: false, partial: !!line.partial };
  const name = id => profiles.find(u => u.id === id)?.source_unit || "";
  const bulkOk = !line.bulk || hasUnit(profiles, line.bulkUnits), panOk = hasUnit(profiles, line.panUnits);
  return { bulk: bulkOk ? line.bulk : `write ${name(startUnit(profiles, line.bulkUnits))}`,
    pan: panOk ? line.pan : `write ${name(startUnit(profiles, line.panUnits))}`, panNote: panOk ? line.panNote : "", changed: !bulkOk || !panOk,
    // A fraction of the opened container only means something when backup is counted in that container.
    partial: !!line.partial && bulkOk };
}
