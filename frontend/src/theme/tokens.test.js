import fs from "fs";
import path from "path";

// The light look has to be readable in a bright kitchen and a dim walk-in, so its text pairs are held to
// the accessibility minimums (4.5:1 for text, 3:1 for the edge of a box you type in).
const src = path.join(__dirname, "..");
const css = fs.readFileSync(path.join(__dirname, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const block = selector => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`No ${selector} block`);
  return Object.fromEntries([...css.slice(at, css.indexOf("}", at)).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
};
const LIGHT = '[data-jm-theme="light"]';
const looks = Object.fromEntries(["owner", "berts", "rudds", "papa_leonis"].map(store =>
  [store, { ...block(":root"), ...block(LIGHT), ...(store === "owner" ? {} : block(`${LIGHT}[data-jm-store="${store}"]`)) }]));

const hex = (look, name) => {
  const value = look[name], ref = /^var\((--[a-z0-9-]+)\)$/.exec(value || "");
  return ref ? hex(look, ref[1]) : value;
};
const luminance = color => {
  if (!/^#[0-9A-Fa-f]{6}$/.test(color || "")) throw new Error(`Not a plain colour: ${color}`);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (look, a, b) => {
  const [hi, lo] = [luminance(hex(look, a)), luminance(hex(look, b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const PAGE = ["--jm-bg", "--jm-surface", "--jm-surface-2", "--jm-surface-3", "--jm-field"];
const TEXT = ["--jm-ink-strong", "--jm-ink", "--jm-ink-2", "--jm-ink-3", "--jm-ok", "--jm-warn", "--jm-bad", "--jm-info", "--jm-accent", "--jm-brand", "--jm-shift", "--jm-saved", "--jm-mid"];

test("every text colour in the light look reads on every page colour, for each store", () => {
  const weak = [];
  for (const [store, look] of Object.entries(looks)) {
    for (const text of TEXT) for (const page of PAGE) if (contrast(look, text, page) < 4.5) weak.push(`${store}: ${text} on ${page}`);
    for (const fill of ["--jm-accent", "--jm-brand", "--jm-shift"]) if (contrast(look, "--jm-on-accent", fill) < 4.5) weak.push(`${store}: button text on ${fill}`);
    for (const [text, soft] of [["--jm-ok", "--jm-ok-soft"], ["--jm-bad-ink", "--jm-bad-soft"], ["--jm-count", "--jm-count-soft"], ["--jm-brand", "--jm-brand-soft"],
      ["--jm-warn", "--jm-warn-soft"], ["--jm-ink-strong", "--jm-accent-soft"], ["--jm-ink-2", "--jm-accent-soft"], ["--jm-info", "--jm-info-soft"], ["--jm-mid", "--jm-mid-soft"], ["--jm-accent", "--jm-brand-soft"]])
      if (contrast(look, text, soft) < 4.5) weak.push(`${store}: ${text} on ${soft}`);
    for (const box of ["--jm-surface", "--jm-field"]) if (contrast(look, "--jm-line-strong", box) < 3) weak.push(`${store}: box edge on ${box}`);
  }
  expect(weak).toEqual([]);
});

test("the light look sets every colour the dark one has, and leaves the dark one alone", () => {
  expect(Object.keys(block(":root")).filter(name => !(name in block(LIGHT)))).toEqual([]);
  expect(block(":root")).toMatchObject({ "--jm-bg": "#0B0F17", "--jm-surface": "#161F30", "--jm-ink": "#F1F5F9", "--jm-accent": "#F97316" });
});

test("no screen uses a fixed pale text colour the light look doesn't replace", () => {
  const files = new Set();
  const walk = file => {
    if (files.has(file)) return;
    files.add(file);
    for (const [, spec] of fs.readFileSync(file, "utf8").matchAll(/from "(\.[^"]+)"/g)) {
      const at = path.resolve(path.dirname(file), spec);
      const found = [at, `${at}.js`].find(f => fs.existsSync(f) && fs.statSync(f).isFile());
      if (found) walk(found);
    }
  };
  walk(path.join(src, "App.js"));   // every page is light in the new look (Jeff 2026-12-22), the staff screens with them
  expect(files.size).toBeGreaterThan(60);
  const used = new Set([...files].flatMap(f => [...fs.readFileSync(f, "utf8")
    .matchAll(/(?<![\w:-])((?:[a-z-]+:)*text-(?:slate|gray|zinc|amber|yellow|orange|emerald|green|red|rose|sky|blue)-(?:[1-5]00|600))(?![\w/])/g)].map(m => m[1])));
  const light = css.slice(css.indexOf(LIGHT));
  expect([...used].filter(name => !light.includes(`.${name.replace(/:/g, "\\:")}`))).toEqual([]);
});
