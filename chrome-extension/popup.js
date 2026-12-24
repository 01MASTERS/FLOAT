const enabledEl = document.getElementById("enabled");
const dotEl = document.getElementById("dot");
const statusEl = document.getElementById("status");

async function showStatus() {
  const answer = await fetch("http://127.0.0.1:47823/api/ping", { method: "POST" }).catch(() => null);
  const linked = Boolean(answer?.ok) && enabledEl.checked;
  dotEl.className = linked ? "dot ok" : "dot";
  statusEl.textContent = !enabledEl.checked
    ? "Turned off."
    : linked
    ? "Linked to FLOAT. Nothing else to set up."
    : answer
    ? "This FLOAT is older than the extension. Update FLOAT."
    : "FLOAT isn't running. It links by itself once it is.";
}

chrome.storage.local.get("enabled").then(({ enabled }) => {
  enabledEl.checked = enabled !== false;
  showStatus();
});

enabledEl.addEventListener("change", async () => {
  await chrome.storage.local.set({ enabled: enabledEl.checked });
  chrome.runtime.sendMessage({ type: "enabled-changed" }).catch(() => {});
  showStatus();
});
