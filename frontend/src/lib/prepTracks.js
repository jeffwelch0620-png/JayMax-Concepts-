// Native prep tracks. Salad Bar runs only at Bert's; backend/prep_tracks.py and
// migrations/20261029_salad_prep_track.sql enforce the same rule.
const ALL = [
  { id: "daily", label: "Daily Prep" },
  { id: "bulk", label: "Bulk Prep" },
  { id: "salad", label: "Salad Bar Prep" },
];
export const prepTracks = rid => ALL.filter(t => t.id !== "salad" || rid === "berts");
export const validPrepTrack = (rid, track) => prepTracks(rid).some(t => t.id === track);
// Where a store's Bulk is made (backend/bulk_supply.py MAKERS): Rudd's makes Bert's Bulk, so Bert's
// staff never prep Bulk (Jeff 2026-12-21). Bert's managers keep the Bulk flow for pars, requests and counts.
export const BULK_MADE_AT = { berts: "rudds" };
export const staffPrepTracks = rid => prepTracks(rid).filter(t => t.id !== "bulk" || !BULK_MADE_AT[rid]);
export const validStaffPrepTrack = (rid, track) => staffPrepTracks(rid).some(t => t.id === track);
// The one nightly count walkthrough (Jeff 2026-12-21): every flow, Bulk first, in one visit. Salad Bar is left off for
// now (Jeff 2026-12-23: "keep it as pending when I get the list and storage areas for that setup"). To bring it back,
// empty NOT_COUNTED_YET here and in backend/night_count_status.py.
const NOT_COUNTED_YET = ["salad"];
export const NIGHTLY_WALKTHROUGH = "all";
export const walkthroughFlows = rid => ["bulk", "daily", "salad"].filter(f => !NOT_COUNTED_YET.includes(f) && prepTracks(rid).some(t => t.id === f));
export const prepTrackLabel = track => ALL.find(t => t.id === track)?.label || track;
// Bulk runs on Tuesday (weekday pars, covering Tuesday to Thursday) and Friday (weekend pars,
// Friday to Monday); null on other days. backend/prep_day_tasks.py bulk_day_group and
// migrations/20261203_bulk_run_days_tue_fri.sql enforce the same.
export const bulkDayGroup = iso => ({ 2: "weekday", 5: "weekend" })[new Date(`${iso}T12:00:00Z`).getUTCDay()] || null;
export const bulkDayGroupLabel = iso => ({ weekday: "Tuesday run: weekday pars", weekend: "Friday run: weekend pars" })[bulkDayGroup(iso)] || "Bulk runs are on Tuesday or Friday";
