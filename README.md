<div align="center">

<img src="assets/brand/icon.svg" width="88" alt="">

# FLOAT

**A Dynamic Island for Windows.**

Music, messages, downloads, meetings and your AI agents, in one small black pill at the top of your screen.

[**Download**](https://github.com/01MASTERS/FLOAT/releases/latest) · [User guide](docs/USER_GUIDE.md) · [What's new](CHANGELOG.md) · [Build it yourself](#build-it-yourself)

<img src="assets/screenshots/panel-home.png" width="720" alt="FLOAT open on Home: album art, player controls, the time, the weather and the next meeting">

</div>

## It grows to fit what's happening

| | |
|:---:|:---:|
| <img src="assets/screenshots/pill-media.png" alt="A song playing, with live sound bars"><br>**Music**, with bars that follow the sound | <img src="assets/screenshots/pill-agent.png" alt="Claude working on step 2 of 5, for 12 minutes"><br>**AI agents**, with their step and a timer |
| <img src="assets/screenshots/pill-files.png" alt="Copying 840 items, 62 percent"><br>**Copying, moving, extracting** | <img src="assets/screenshots/pill-download.png" alt="A finished download with an Open button"><br>**Downloads**, from start to Open |
| <img src="assets/screenshots/pill-reply.png" alt="A WhatsApp message with a Reply button"><br>**Messages** you can answer right there | <img src="assets/screenshots/pill-hello.png" alt="A friendly message: 3 things to do. Which one's first, Alex?"><br>**A friendly word** about your day |

Also: calls, volume and brightness, battery, Bluetooth devices, camera and microphone use, timers and meetings about to start. When two things happen at once, the second one splits off into its own bubble.

## Install

1. Download `FLOAT_<version>_x64-setup.exe` from the [latest release](https://github.com/01MASTERS/FLOAT/releases/latest) and run it.
2. If Windows says it *protected your PC*, choose **More info → Run anyway**. FLOAT isn't signed with a paid certificate, so Windows doesn't recognise it. GitHub lists each file's SHA-256 checksum if you want to check your download.
3. FLOAT asks your name and walks you through the browser extension and notification access. You can skip both: **Settings › Setup Guide** has them too.

Needs Windows 10 (1809) or Windows 11. The glass look needs Windows 11. More in the [install guide](docs/INSTALL.md).

## What's inside

Rest the pointer on the island to open it, or press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>.

### Follow your AI agents

<img src="assets/screenshots/panel-agents.png" width="720" alt="The Agents tab: Claude's checklist with a pixel pet walking along the progress bar">

Claude Code and Antigravity show up on their own, with nothing to set up: the checklist, what they're doing now with a log of every step, how long it has taken and the tokens used. Each has its own colours and a little pet that walks along as steps get done. Your own builds can report in with [one script](scripts/float-task.ps1).

Turn it on in **Settings › Live Status**, and Claude's "may I run this?" comes to the island too, with **Allow** and **Deny**.

### Everything that needs a look, in one place

<img src="assets/screenshots/panel-activity.png" width="720" alt="The Activity list: a zip being extracted, a download and a notification">

Windows notifications, unread Gmail, downloads and file jobs, each with the icon of the app it came from. Finished copies, moves, deletions and extractions stay as a history. Keep them on separate tabs or in one list, and clear one or all.

<img src="assets/screenshots/panel-reply.png" width="720" alt="Replying to a WhatsApp message from the island">

Reply to WhatsApp, and to any app whose Windows notification has a reply box, without opening it. When a message holds a sign-in or payment code, a **Copy** button takes just the code, and no clipboard history keeps it.

### Control your PC

<img src="assets/screenshots/panel-controls.png" width="720" alt="Controls: Wi-Fi, Bluetooth, volume, brightness, CPU and RAM">

Join Wi-Fi networks and connect Bluetooth devices in place, or switch on the hotspot, airplane mode, Night light or dark mode with one press. While Snipping Tool or OBS records your screen, the island shows the time and a Stop button. Drag the brightness slider and the panel steps aside, so you see the screen. Click CPU or RAM for Task Manager.

<img src="assets/screenshots/panel-sound.png" width="720" alt="The sound panel: outputs, spatial sound and a volume slider for each app">

Choose where sound plays, turn on spatial sound and set the volume of each app.

### Find, paste and keep

| | |
|:---:|:---:|
| <img src="assets/screenshots/search.png" alt="Search results for 'ch'"><br>**Search** apps, files, settings and quick sums | <img src="assets/screenshots/paste.png" alt="The paste picker with a pinned snippet and recent copies"><br>**Paste** anything you copied, or a pinned snippet |
| <img src="assets/screenshots/panel-tasks.png" alt="A short to-do list"><br>**Tasks and notes**, with reminders: "call mom at 6pm" | <img src="assets/screenshots/panel-timer.png" alt="A 20 minute timer with presets"><br>**Timer and stopwatch** |
| <img src="assets/screenshots/panel-calendar.png" alt="Today's meetings, with a Join button"><br>**Calendar**, with Join for Meet, Zoom and Teams | <img src="assets/screenshots/panel-weather.png" alt="Weather for Lisbon with the hours and days ahead"><br>**Weather** |

There's more: drop files on the island to park them in the **Tray**, copy text out of any image with **Copy Text**, and mute your microphone from anywhere.

### A bit of personality

| | |
|:---:|:---:|
| <img src="assets/screenshots/first-run.png" alt="Nice to meet you, Alex"><br>It asks your name | <img src="assets/screenshots/christmas.png" alt="Home on Christmas Eve, with snow and three small trees"><br>It knows its holidays |

FLOAT says hello when you come back, or tells you in one line what you missed, and drops a line that fits the moment: a meeting coming up, a long evening, an empty to-do list. **Settings › Appearance** sets how often, down to never.

### Make it yours

<img src="assets/screenshots/settings.png" width="720" alt="The Settings window on Live Status">

A pill or a notch. Black, or glass that blurs what's behind it. Docked at the top or floating anywhere. Calm or bouncy. **Settings › Live Status** shows what every feature is doing, and plays samples so you can see each one. **Settings › Performance** draws how much memory FLOAT uses.

## Shortcuts

Change any of them in **Settings › Keyboard**.

| Press | To |
|:--|:--|
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> | Open or close FLOAT |
| <kbd>Alt</kbd>+<kbd>Space</kbd> | Search |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> | Paste from history |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> | Copy text from anything on screen |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd> | Mute or unmute your microphone |

If another app already uses one, FLOAT picks a free one; Settings shows which.

**On the island:** scroll to change the volume, scroll sideways to skip a song, middle-click to pause, swipe a notification up to dismiss it, drag to move it anywhere.

## The browser extension

Optional, for Chrome, Edge and Brave. It gives each YouTube, Spotify or Twitch tab its own player, shows live download progress with pause and resume, and brings in unread Gmail. The setup on first start explains the two steps, and so does **Settings › Setup Guide**. It talks only to FLOAT on your own PC.

## Privacy

FLOAT has no account, no analytics and no server. Your data stays on your PC, and these are the only things that go online:

| What | Sends | Default |
|:--|:--|:--|
| Update check | Asks GitHub for the latest version number, once a day | On |
| Weather | Your city, to [open-meteo.com](https://open-meteo.com). Without a city, [ip-api.com](https://ip-api.com) or [freeipapi.com](https://freeipapi.com) finds it from your IP address | Off |
| Synced lyrics | The song's title, artist, album and length, to [lrclib.net](https://lrclib.net) | Off |
| Calendar | Downloads the calendar links you paste | Off |
| Live scores | Asks ESPN for the matches of a sport, not for your team | Off |
| Browser extension | Downloads the artwork of what's playing, from the site it's on | Off until you add it |

Clipboard history lives in memory only and skips what password managers mark as private. Replies are sent by the app itself, not by FLOAT.

## Build it yourself

You need [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) and the Visual Studio 2022 C++ Build Tools.

```powershell
git clone https://github.com/01MASTERS/FLOAT.git
cd FLOAT
npm install
npm run tauri dev
```

| To | Run |
|:--|:--|
| Build the setup program | `npm run tauri build -- --bundles nsis` |
| Run the native tests | `cargo test` in `src-tauri` |
| Run the TypeScript tests (Node.js 22+) | `node --test "scripts/*.test.mjs"` |
| Build the MSIX package | `.\scripts\package-msix.ps1` |

FLOAT is a [Tauri 2](https://tauri.app) app: the island is React and TypeScript in [`src`](src), and everything that touches Windows is Rust in [`src-tauri/src`](src-tauri/src). The [developer guide](docs/DEVELOPMENT.md) goes deeper, and [CONTRIBUTING.md](CONTRIBUTING.md) explains how to send a change.

## License

[MIT](LICENSE). FLOAT was created by Sahaj Alatage.

<sub>Screenshots show FLOAT's own screens with sample content.</sub>
