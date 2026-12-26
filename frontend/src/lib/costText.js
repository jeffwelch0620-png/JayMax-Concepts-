// How a cost is said on a page. The server works every cost out and rounds it; nothing here adds or divides.
const unitName = u => u === "fl_oz" ? "fl oz" : u;
export const money = v => Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" });
// Under a dollar a cent is too coarse: an ounce of sauce at $0.0413 would read $0.04.
export const unitMoney = v => Number(v).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: Math.abs(Number(v)) < 1 ? 4 : 2 });
export const perUnit = unit => unit === "each" ? "each" : `${unit === "oz" ? "an" : "a"} ${unitName(unit)}`;
export const costText = (v, unit) => `${unitMoney(v)} ${perUnit(unit)}`;
export const amountOf = (v, unit) => `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 3 })}${unit === "each" ? "" : ` ${unitName(unit)}`}`;
export const shortDay = iso => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
