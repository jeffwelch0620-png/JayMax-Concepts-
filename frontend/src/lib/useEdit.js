import { useEffect, useRef } from "react";
import { useRetainedDraft } from "./saveIntegrity";
import { errorText, refused } from "./useSave";

// One thing being changed on a Setup page, kept in the App's draft store so it is still there after another page was
// opened. A save here can write several records. While it runs, and after it stopped partway, the page holds exactly
// what was sent (edit.again): pressing Save sends that again and what already landed is found to be there. To change
// something else the person goes back to the list and opens it fresh. outside: called when a save that was started
// before this page was opened comes to an end.
export function useEdit(key, drafts, outside) {
  const [edit, setEdit, done, , reconcile] = useRetainedDraft(key, null, drafts), mine = useRef(null), last = useRef(null), call = useRef(outside); call.current = outside;
  useEffect(() => { const was = last.current; last.current = edit?.saving || null; if (was && was !== edit?.saving && was !== mine.current) call.current(); }, [edit]);
  return { edit, setEdit, clear: () => edit && done(edit, null),
    begin: want => { const job = { ...edit, held: !!edit.again, again: want, saving: crypto.randomUUID(), failed: null }; mine.current = job.saving; setEdit(job); return job; },
    finish: job => done(job, null),
    // Nothing was written, now or by an earlier press: what was typed can be corrected. Otherwise the same request stays.
    fail: (job, e, more = {}) => reconcile(r => r?.saving === job.saving, r => ({ ...r, ...more, saving: null, failed: failedText(e, job.held), again: untouched(e) && !job.held ? null : r.again })) };
}
// told: the store's save says no in words, without a status.
const unsure = e => !e.told && !refused(e);
// A call that never answers would keep the page locked, so after a minute it counts as no answer.
export function within(call, ms = 60000) { let t; return Promise.race([call, new Promise((ok, no) => { t = setTimeout(() => no(new Error("No answer came back. Check the connection.")), ms); })]).finally(() => clearTimeout(t)); }
export const untouched = e => !e.done?.length && (!!e.stop || !e.part || !unsure(e));
export function failedText(e, held) {
  const some = e.done?.length ? ` Saved so far: ${e.done.join(", ")}.` : "", what = e.stop || !e.part || !unsure(e) ? errorText(e).replace(/([^.!?])$/, "$1.") : `No answer came back while saving ${e.part}.`;
  return `${what}${some}${e.stop && (held || e.done?.length) ? " Go back to the list and open it again." : untouched(e) && !held ? "" : " Press Save again to finish it, or go back to the list and open it again to change something."}`;
}
