const KEY = "float_update_check_v1";
const NONE = { at: 0, dismissed: "", latest: "" };

/** When GitHub was last asked, the newest version it has, and the one you said Later to. */
export function loadUpdateCheck(): typeof NONE {
  try {
    return { ...NONE, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return NONE;
  }
}

export function saveUpdateCheck(patch: Partial<typeof NONE>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...loadUpdateCheck(), ...patch }));
  } catch {
    // Not saved; it checks again next time.
  }
}

/** The version that is out while this one runs, or null. It stays until you update. */
export function pendingUpdate(current: string): string | null {
  const { latest } = loadUpdateCheck();
  return latest.localeCompare(current, "en", { numeric: true }) > 0 ? latest : null;
}
