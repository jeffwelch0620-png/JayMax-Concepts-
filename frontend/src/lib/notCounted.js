// An item last night's closer marked "can't count" (backend prep_observations.NOT_COUNTED). It is never
// a zero: whoever preps or orders from the count is told to check it first.
const WHY = { not_found: "couldn't find it", not_reached: "couldn't get to it", not_carried: "marked it as not carried there", no_container: "couldn't count it because its container isn't set up in the app" };
export const checkFirst = (item, store) => `Check before prep: ${item.name}${store ? ` for ${store}` : ""}. Last night's closer ${WHY[item.reason] || "couldn't count it"}, so no amount was asked for.`;
