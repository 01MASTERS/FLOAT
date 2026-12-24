# Roadmap: FLOAT - Calendar, Tasks & Sizing Expansion

## Overview

Expand FLOAT into a full-featured desktop calendar and productivity companion across 3 coarse phases. Phase 1 fixes the native Rust parsing engine for all-day events and annual recurring birthdays, adds `VTODO` Google Tasks parsing, and enables multi-feed URL configuration. Phase 2 introduces the dedicated Calendar/Agenda tab on `FloatSurface` alongside the closest-event display on the Home clock line. Phase 3 implements notch alerts for starting events and morning birthdays, double-click inline task editing, and scales FLOAT down to 85%.

## Phases

- [x] **Phase 1: Native Calendar Engine & Multi-Feed Aggregation** - Fix all-day/birthday recurrence parsing, extract tasks, and support multiple ICS feeds in Settings. (completed 2026-10-30)
- [x] **Phase 2: Dedicated Calendar Surface Tab & Home Line Closest Event** - Build the full Agenda view on FloatSurface and show the closest event on the Home line with click navigation. (completed 2026-10-30)
- [x] **Phase 3: Notch Alerts, Inline Task Editing & 85% Sizing** - Add notch reminder pills, double-click task editing in TasksView, and scale FLOAT to 85%. (completed 2026-10-30)

## Phase Details

### Phase 1: Native Calendar Engine & Multi-Feed Aggregation

**Goal**: Overhaul Rust calendar parser to handle all-day events (`VALUE=DATE`), annual recurring birthdays (`rrule`), Google Tasks (`VTODO`), remove the 3-event limit, and allow configuring multiple calendar URLs in Settings.
**Mode**: mvp
**Depends on**: Nothing (first phase)
**Requirements**: CAL-01, CAL-02, CAL-03, CAL-04
**Success Criteria** (what must be TRUE):
  1. All-day events and annual recurring birthdays from Google Calendar feeds parse and expand properly without errors.
  2. Google Tasks (`VTODO`) are parsed and extracted with due dates and completion states.
  3. Settings view allows configuring, labeling, and persisting multiple calendar URLs under one account.
  4. Rust backend aggregates events from all configured feeds within the 30-day horizon (up to 50 events).

**Plans**: 2/2 plans complete

Plans:
**Wave 1**
- [x] 01-01: Update Rust backend (`calendar.rs`) with `VALUE=DATE` normalization, `VTODO` parsing, and multi-feed aggregation.

**Wave 2** *(blocked on Wave 1 completion)*
- [x] 01-02: Update Settings UI and Platform Abstraction Layer to configure and persist multiple calendar feed URLs.

### Phase 2: Dedicated Calendar Surface Tab & Home Line Closest Event

**Goal**: Provide a dedicated Calendar / Agenda tab on `FloatSurface` with chronological grouping and distinct badges, while surfacing the single closest event on the Home clock line with direct click navigation.
**Mode**: mvp
**Depends on**: Phase 1
**Requirements**: CAL-05, CAL-06, CAL-07, NOTCH-01, NOTCH-02
**Success Criteria** (what must be TRUE):
  1. Users can open a dedicated Calendar tab on `FloatSurface` showing upcoming events grouped into Today, Tomorrow, and Later sections.
  2. Calendar items display distinct visual badges and icons (🎂 Birthdays, 📅 Meetings, 📋 Tasks).
  3. Compact Home line dynamically surfaces the closest upcoming or ongoing event or today's birthday/task.
  4. Clicking the Home event chip immediately opens the Calendar tab.

**Plans**: 2/2 plans complete

Plans:
**Wave 1**
- [x] 02-01: Create `CalendarView.tsx` and integrate it into `FloatSurface.tsx` with date sections and category tags.

**Wave 2** *(blocked on Wave 1 completion)*
- [x] 02-02: Connect Home line in `HomeView.tsx` to surface closest event with click-to-open Calendar navigation.

### Phase 3: Notch Alerts, Inline Task Editing & 85% Sizing

**Goal**: Add notch alerts for starting events and morning birthdays, enable double-click inline title editing for tasks in `TasksView`, and scale the overall FLOAT overlay and hit regions to 85%.
**Mode**: mvp
**Depends on**: Phase 2
**Requirements**: NOTCH-03, TASK-01, TASK-02
**Success Criteria** (what must be TRUE):
  1. Notch/pill briefly pops up an activity alert when an event is starting or for a birthday in the morning.
  2. Double-clicking any task title in `TasksView` turns it into an inline editable input that saves on Enter/blur and cancels on Escape.
  3. Overall FLOAT dimensions (notch, surface, split bubble) and native hit-test click-through regions scale to 85% with pixel-perfect cursor pass-through.

**Plans**: 2/2 plans complete

Plans:
**Wave 1**
- [x] 03-01: Add `CalendarAlertActivity` to `useActivities.ts` and double-click inline title editing to `TasksView.tsx`.

**Wave 2** *(blocked on Wave 1 completion)*
- [x] 03-02: Implement 85% proportional scaling across `FloatShell.tsx`, CSS variables, and hit-testing rectangles.

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Native Calendar Engine & Multi-Feed Aggregation | 2/2 | Complete    | 2026-10-30 |
| 2. Dedicated Calendar Surface Tab & Home Line Closest Event | 2/2 | Complete    | 2026-10-30 |
| 3. Notch Alerts, Inline Task Editing & 85% Sizing | 2/2 | Complete    | 2026-10-30 |

### Phase 4: Settings UI Fix, Auto-Hide Pill, Weather Cache & Notification Animation

**Goal:** Fix Settings window 85% transform clipping bug, add Auto-Hide vs Always-Visible Pill toggle with top-center trigger zone, persist weather cache locally with TTL and silent background refresh, and polish notification dismissal/expiry animations.
**Requirements**: UI-01, PILL-01, WX-01, NOTIF-01
**Depends on:** Phase 3
**Success Criteria:**
  1. Settings window fills 100% of its frame with properly rounded Windows 11 corners, clean alignment, and zero clipping at minimum height (`720x480`) and default height.
  2. Auto-Hide Pill toggle in Settings > Island hides the pill cleanly off-screen when enabled and reveals it smoothly on hovering the top-center trigger zone (unless pinned by an urgent/active interaction).
  3. Last successful weather payload persists locally (with timestamp & TTL), renders immediately on startup/offline reconnect without `"Detecting weather..."`, and refreshes silently in the background when online.
  4. Notification rows and pill banners exit with a smooth slide/scale + fade + layout collapse animation on dismiss or expiry.
**Plans:** 1 plan (in progress)

Plans:
- [x] 04-01: Fix `#root:has(.sw)` transform reset, implement `autoHidePill` + native top-center hover trigger, add `weatherCache.ts`, and polish notification exit transitions.

### Phase 5: Native Direct Bluetooth Controls

**Goal:** Replace Windows Quick Settings flyout redirect in the Bluetooth panel with direct native connect/disconnect controls for paired Bluetooth devices, including device type icons, battery level, loading states, and graceful error handling.
**Requirements**: BT-01, BT-02
**Depends on:** Phase 4
**Success Criteria:**
  1. Bluetooth panel lists paired devices with type icon (headphones/audio/input/other), connection state, and battery level when reported.
  2. Clicking a paired device directly connects or disconnects it in-place using native Windows Bluetooth/Audio APIs without launching Quick Settings or `ms-settings`.
  3. Busy/connecting/disconnecting indicators prevent duplicate actions and display concise inline error messages on failure.
**Plans:** 1 plan

Plans:
- [x] 05-01: Extend `connectivity.rs` with device class/ID metadata and native direct connect/disconnect command, and update `NetworkLists.tsx` / `NetworkLists.css`.

### Phase 6: Media Controls Overhaul & Companion Chrome Extension

**Goal:** Overhaul multi-source media detection and control across native apps and browser tabs (YouTube, Instagram, live streams), backed by a lightweight MV3 companion Chrome extension talking over a token-secured `127.0.0.1` loopback bridge.
**Requirements**: MEDIA-01, MEDIA-02, EXT-01
**Depends on:** Phase 5
**Success Criteria:**
  1. Multiple simultaneous audio/media sources appear cleanly in a flicker-free source switcher without stale metadata or duplicate Chrome entries.
  2. Web media (YouTube, Instagram, generic HTML5 video/audio) reports accurate title, channel/author, thumbnail, mute state, playback state, and live-stream status (`LIVE` badge with no broken progress bar and live-edge seek when DVR exists).
  3. Lightweight MV3 companion Chrome extension (`chrome-extension/`) connects to FLOAT's token-authenticated loopback bridge (`127.0.0.1:47823`) and stays event-driven with minimal memory/CPU overhead.
**Plans:** 1 plan

Plans:
- [x] 06-01: Build `bridge.rs` loopback HTTP/event server + `chrome-extension/` MV3 companion + overhaul `media.rs` fusion/dedup + upgrade `MediaWidgetPill`/`MediaWidgetSurface` with multi-source switcher, mute, and live stream handling.

### Phase 7: Expanded Live Activities & Calendar UI Overhaul

**Goal:** Add Chrome live download progress, Gmail unread threads (click-to-open in browser via local OAuth 2.0 PKCE), real-time Antigravity task/build status, and visually unify CalendarView with FLOAT's liquid glass design system.
**Requirements**: DL-01, GMAIL-01, AGY-01, CAL-08
**Depends on:** Phase 6
**Success Criteria:**
  1. Active Chrome downloads show filename, progress bar/percentage, speed/ETA, and brief completion state in the activity region alongside native Downloads fallback.
  2. Gmail integration uses local Google OAuth 2.0 PKCE (`gmail.readonly`) with DPAPI-encrypted refresh token storage; unread emails appear in the activity area and open their exact Gmail thread URL on click.
  3. Active Antigravity tasks/builds are followed through Antigravity's own activity folder, and other builds through the loopback bridge, with live status indicator, task name, progress, and completion state.
  4. CalendarView matches FLOAT's typography, spacing, hierarchy, contrast, and motion tokens cleanly, and all activity types stack/prioritize concurrently without overlap.
**Plans:** 1 plan

Plans:
- [x] 07-01: Add Chrome download + Antigravity task ingest on `bridge.rs`, add `gmail.rs` (PKCE + DPAPI), add unified activity rows/HUDs + CalendarView overhaul.

### Phase 8: Guided Setup Guide & Version Feature Log

**Goal:** Provide an interactive step-by-step Setup Guide with live connected/pending indicators (onboarding & Settings) and an automatic per-version "What's New" feature log for v3.2.0.
**Requirements**: ONB-01, LOG-01
**Depends on:** Phase 7
**Success Criteria:**
  1. Setup Guide walks through Windows permissions, Chrome extension linking, Gmail OAuth setup, Antigravity tracking setup, Calendar & Weather with live Connected/Pending badges and quick action buttons.
  2. "What's New in FLOAT 3.2" opens automatically once after upgrading to `3.2.0` (persisted per version) and remains accessible from Settings › About.
  3. Package version is consistently updated to `3.2.0` across `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
**Plans:** 1 plan

Plans:
- [x] 08-01: Add Setup Guide page in Settings + onboarding link, extend `Welcome.tsx` for v3.2.0 What's New, bump versions to 3.2.0, and verify end-to-end.
