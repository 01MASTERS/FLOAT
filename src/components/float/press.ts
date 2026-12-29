/** Buttons give under the finger and spring back, everywhere in FLOAT. */
export function feelPresses(): void {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  document.addEventListener("pointerdown", (e) => {
    const button = (e.target as Element).closest?.<HTMLElement>("button:not(:disabled), [role=button]");
    if (!button || still.matches || e.button !== 0) return;
    // About three pixels on each side, whatever the size.
    const deep = 1 - Math.min(0.12, 6 / Math.max(button.offsetWidth, 1));
    const down = button.animate({ scale: ["1", `${deep}`] }, { duration: 90, easing: "ease-out", fill: "forwards" });
    const up = () => {
      down.cancel();
      button.animate({ scale: [`${deep}`, `${1 + (1 - deep) * 0.45}`, `${1 - (1 - deep) * 0.12}`, "1"] }, { duration: 420, easing: "ease-out" });
      removeEventListener("pointerup", up, true);
      removeEventListener("pointercancel", up, true);
    };
    addEventListener("pointerup", up, true);
    addEventListener("pointercancel", up, true);
  });
}
