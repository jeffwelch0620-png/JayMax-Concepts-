import { act } from "react";
import { createRoot } from "react-dom/client";
// Opens a page on a bare screen and works it the way a person does: by the words on its buttons and boxes.
export function page() {
  let root, box, keys = 0;
  global.IS_REACT_ACT_ENVIRONMENT = true; window.localStorage.clear();
  Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID: () => `11111111-1111-4111-8111-${String(keys += 1).padStart(12, "0")}` } });
  document.body.appendChild(box = document.createElement("div")); root = createRoot(box);
  const named = t => [...box.querySelectorAll("button, summary")].find(b => b.textContent.trim() === t || b.getAttribute("aria-label") === t), field = l => { const f = box.querySelector(`[aria-label="${l}"]`); if (!f) throw new Error(`No box "${l}"`); return f; };
  return { box, text: () => box.textContent, button: named, field, all: id => [...box.querySelectorAll(`[data-testid="${id}"]`)],
    show: el => act(async () => root.render(el)), press: async t => { const b = named(t); if (!b) throw new Error(`No button "${t}" in: ${box.textContent.slice(0, 400)}`); await act(async () => b.click()); },
    type: async (l, v) => { const f = field(l), kind = f.tagName === "SELECT" ? HTMLSelectElement : HTMLInputElement; await act(async () => { Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(f, v); f.dispatchEvent(new Event(f.tagName === "SELECT" ? "change" : "input", { bubbles: true })); }); },
    tick: l => act(async () => field(l).click()), close: async () => { await act(async () => root.unmount()); box.remove(); } };
}
