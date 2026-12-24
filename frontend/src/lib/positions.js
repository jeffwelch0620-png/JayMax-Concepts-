// Positions from the JMAX org hierarchy (Jeff 2026-10-30): role code, label and the access class
// it signs in with. backend/positions.py is the source of truth for what each position may do.
export const POSITIONS = [
  { code: "OWN", label: "Owner", role: "owner", group: "Ownership" },
  { code: "OPS", label: "Operations & Integration Lead", role: "owner", group: "Ownership" },
  { code: "GM", label: "General Manager", role: "manager", group: "Managers" },
  { code: "KM", label: "Kitchen Manager", role: "manager", group: "Managers" },
  { code: "FOHM", label: "FOH Manager", role: "manager", group: "Managers" },
  // Jeff 2026-12-21: the Prep Manager covers Bulk and Daily prep at both stores (code kept as BPM).
  { code: "BPM", label: "Prep Manager (Bulk and Daily, both stores)", role: "manager", group: "Managers" },
  { code: "SL-BOH", label: "BOH Shift Leader", role: "manager", group: "Shift leaders" },
  { code: "SL-FOH", label: "FOH Shift Leader", role: "manager", group: "Shift leaders" },
  { code: "BPC", label: "Bulk Prep Cook", role: "staff", group: "Team" },
  { code: "LC-GRL", label: "Grill Cook", role: "staff", group: "Team" },
  { code: "LC-PZA", label: "Pizza Cook", role: "staff", group: "Team" },
  { code: "LC-APZ", label: "Assistant Pizza Cook", role: "staff", group: "Team" },
  { code: "LC-EXP", label: "Expo", role: "staff", group: "Team" },
  { code: "LC-SLP", label: "Salad/Pasta Cook", role: "staff", group: "Team" },
  { code: "LC-FRY", label: "Fry Cook", role: "staff", group: "Team" },
  { code: "LC-PRP", label: "Prep Cook", role: "staff", group: "Team" },
  { code: "LC-SBA", label: "Salad Bar Attendant", role: "staff", group: "Team" },
  { code: "FOH-SRV", label: "Server", role: "staff", group: "Team" },
  { code: "FOH-HST", label: "Host", role: "staff", group: "Team" },
  { code: "FOH-RUN", label: "Runner", role: "staff", group: "Team" },
  { code: "FOH-BW", label: "Back Window / Take Out", role: "staff", group: "Team" },
  { code: "DSH", label: "Dishwasher", role: "staff", group: "Team" },
  { code: "AUD", label: "Auditor (read-only)", role: "readonly", group: "Read-only" },
];
export const positionLabel = code => POSITIONS.find(p => p.code === code)?.label || code;
export const positionRole = code => POSITIONS.find(p => p.code === code)?.role;
// Preparing more or less than par for a day (positions.py par_exception). The server checks it again.
export const canChangePar = user => user?.role === "owner" || ["OPS", "GM", "BPM"].includes(user?.position);
// Putting people on stations (positions.py accept_staff_work) and picking the station that makes an item
// (edit_staff_work). A manager login with no position keeps what managers could do before positions.
const lead = extra => user => user?.role === "owner" || (user?.role === "manager" && (!user.position || ["OPS", "GM", "KM", "BPM", ...extra].includes(user.position)));
export const canMovePeople = lead(["SL-BOH"]);
export const canSetStations = lead([]);
// Unlocking someone after too many wrong PINs (positions.py unlock_pins). Shift leaders can't.
export const canUnlockStaff = lead(["FOHM"]);
// Making, sending for approval and placing orders (positions.py create_orders), and saying yes to someone else's
// (approve_orders). Shift leaders and the Prep Manager do neither. The server checks both again.
const orders = codes => user => user?.role === "owner" || (user?.role === "manager" && (!user.position || codes.includes(user.position)));
export const canOrder = orders(["OPS", "GM", "KM", "FOHM"]);
export const canApproveOrders = orders(["OPS", "GM"]);
// Who may hold more than one store besides owners (positions.py store_limit): the Prep Manager runs Bulk for both
// kitchens, and a read-only login reads them all. Every other manager and staff login has one store (Jeff 2026-12-22).
export const manyStores = (position, role) => position === "BPM" || (POSITIONS.find(p => p.code === position)?.role || role) === "readonly";
export const POSITION_GROUPS = [...new Set(POSITIONS.map(p => p.group))];
// Analytics is for the General Manager and above and the read-only Auditor (positions.py see_analytics,
// Jeff 2026-11-06 and 2026-11-19); a login
// with no position keeps its access class, so only owners. The server checks it again.
export const canSeeAnalytics = user => {
  const own = POSITIONS.find(p => p.code === user?.position);
  return own && own.role === user?.role ? ["OWN", "OPS", "GM", "AUD"].includes(own.code) : user?.role === "owner";
};
// Waste reports from the Companion are reviewed by a Kitchen or Prep Manager and above (positions.py
// review_waste). A manager or owner with no position keeps it, as the server allows.
export const canReviewWaste = user => {
  const own = POSITIONS.find(p => p.code === user?.position);
  return own && own.role === user?.role ? ["OWN", "OPS", "GM", "KM", "BPM"].includes(own.code) : ["owner", "manager"].includes(user?.role);
};
