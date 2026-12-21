import { SHEET } from "./bulkCountSheet";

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
