import { useEffect, useRef, useState } from "react";

// Every save on the new prep pages (prep list, Bulk, approvals). The exact request is kept with its key until the
// server confirms it, so pressing again after a lost answer repeats that save and can never make a second one. A
// refusal means nothing was saved, so the request is dropped. kept: the App's draft store, so an unconfirmed save
// is still there after another page was opened.
export const errorText = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
export const refused = e => [400, 403, 404, 409, 422, 428].includes(e?.response?.status);
export const UNCONFIRMED = "This wasn't confirmed. Try again; it can't be saved twice.";

export function useSave(scope, kept) {
  const own = useRef(new Map()), store = kept || own.current, live = useRef(true), last = useRef(null);
  const [busy, setBusy] = useState(""), [error, setError] = useState(null), key = id => `save:${scope}:${id}`;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // make: builds { body, ...what send needs }; send(attempt); good(answer, attempt): the server's answer is this save's.
  // what: what this press means, for a save the server guards by revision. A kept request that meant something else is
  // dropped: had it landed, the new one is refused and the page shows what was saved. Without it (recording a batch,
  // which has no revision) the kept request is always the one sent.
  async function run(id, make, send, good, what = null) {
    setBusy(id); setError(null); last.current = null; let sent = false;
    try {
      let a = store.get(key(id));
      if (a && what !== null && a.what !== what) { store.delete(key(id)); a = null; }
      if (!a) {
        const made = await make();
        if (!live.current) return null;   // the page was left before anything was sent
        a = { key: crypto.randomUUID(), ...made, what }; store.set(key(id), a);
      }
      sent = true;
      const r = await send(a);
      if (!good(r, a)) throw new Error(UNCONFIRMED);
      store.delete(key(id));
      return r;
    } catch (e) {
      last.current = e?.response?.status || 0; if (refused(e)) store.delete(key(id));
      if (live.current) setError({ id, text: sent && !e?.response && (e?.request || /network error|timeout/i.test(e?.message)) ? UNCONFIRMED : errorText(e), refused: refused(e), status: e?.response?.status });
      return null;
    } finally { if (live.current) setBusy(""); }
  }
  return { run, busy, error, clear: () => setError(null), waiting: id => store.get(key(id)) || null, unsettled: () => [...store.keys()].filter(k => k.startsWith(key(""))).map(k => k.slice(key("").length)), forget: id => store.delete(key(id)), isLive: () => live.current, status: () => last.current };
}
