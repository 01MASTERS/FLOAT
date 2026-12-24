# FLOAT Companion (Chrome, Edge and Brave)

Shows this browser's media tabs, live streams, downloads (with pause and resume) and unread Gmail in FLOAT.

## Install

1. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
2. Click **Load unpacked** and pick this `chrome-extension` folder. Keep the folder: the browser runs the extension from it.

That's all. It links to FLOAT by itself, now and after every restart.

## Privacy

- It only talks to FLOAT on this PC (`127.0.0.1`) and, for unread mail, to Gmail with the sign-in this browser already has. No password, key or token is asked for or stored.
- FLOAT only accepts this extension: the browser stamps each request with the extension's id, which web pages can't fake.
- Turn it off any time from its toolbar button.
