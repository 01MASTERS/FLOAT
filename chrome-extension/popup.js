const portEl = document.getElementById("port");
const tokenEl = document.getElementById("token");
const enabledEl = document.getElementById("enabled");
const dotEl = document.getElementById("dot");
const statusEl = document.getElementById("status");

async function test(port, token) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (!token) {
      dotEl.className = "dot";
      statusEl.textContent = `FLOAT ${data.version} found — paste your token to link.`;
      return;
    }
    const auth = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (auth.ok) {
      dotEl.className = "dot ok";
      statusEl.textContent = `Connected to FLOAT ${data.version}`;
    } else {
      dotEl.className = "dot";
      statusEl.textContent = "Token rejected — copy the latest token from FLOAT.";
    }
  } catch {
    dotEl.className = "dot";
    statusEl.textContent = "FLOAT bridge unreachable (make sure FLOAT is running).";
  }
}

chrome.storage.local.get(["port", "token", "enabled"]).then((cfg) => {
  portEl.value = cfg.port || 47823;
  tokenEl.value = cfg.token || "";
  enabledEl.checked = cfg.enabled !== false;
  test(portEl.value, tokenEl.value.trim());
});

document.getElementById("save").addEventListener("click", async () => {
  const port = Number(portEl.value) || 47823;
  const token = tokenEl.value.trim();
  const enabled = enabledEl.checked;
  await chrome.storage.local.set({ port, token, enabled });
  await test(port, token);
  chrome.runtime.sendMessage({ type: "pair-updated" }).catch(() => {});
});
