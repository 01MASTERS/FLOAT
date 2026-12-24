# FLOAT Companion (Chrome / Edge / Brave Extension)

Lightweight Manifest V3 extension connecting browser media tabs (YouTube, Instagram, Twitch, Spotify Web) and live Chrome download progress to FLOAT Dynamic Island over `127.0.0.1:47823`.

## Install (Unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this `chrome-extension/` folder.
4. Click the **FLOAT Companion** toolbar icon, paste the **Pairing Token** from **FLOAT Settings › Setup Guide**, and click **Save & Test**.

## Privacy & Overhead

- Communicates exclusively with `http://127.0.0.1:47823` using a per-install random Bearer token.
- Zero external servers, zero analytics, and event-driven MV3 wake-ups.
