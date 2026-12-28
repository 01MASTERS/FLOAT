const KEY = "float_told_v1";
const KEPT = 60;

/** True the first time it is asked about `what`, also over restarts. */
export function tellOnce(what: string): boolean {
  let told: string[] = [];
  try {
    told = JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    // Start a new list.
  }
  if (!Array.isArray(told)) told = [];
  if (told.includes(what)) return false;
  try {
    localStorage.setItem(KEY, JSON.stringify([what, ...told].slice(0, KEPT)));
  } catch {
    // It may be said once more.
  }
  return true;
}
