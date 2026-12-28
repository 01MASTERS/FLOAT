import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ConnectivityState,
  getBrightness,
  getCurrentAudioDevice,
  getPowerState,
  getQuick,
  getVolume,
  openSettingsPage,
  PowerPayload,
  QuickName,
  QuickState,
  Recording,
  runSystemCommand,
  setBrightness,
  setQuick,
  setRadio,
  setVolume,
  subscribeToAudioDevice,
  subscribeToBrightness,
  subscribeToPower,
  subscribeToQuick,
  subscribeToVolumeChanged,
  textgrabStart,
  toggleMute,
  VolumeState,
} from "../../platform";
import { useConnectivity } from "./useConnectivity";
import { SunIcon } from "./StatusHud";
import { Bar } from "./Bar";
import { BluetoothList, SoundView, WifiList } from "./NetworkLists";
import { StatsStrip } from "./Widgets";
import { RecordingTime } from "./RecordingHud";
import { BatteryCharging, BatteryMedium, Bluetooth, ChevronDown, ChevronRight, Coffee, MonitorUp, Moon, Plane, RadioTower, ScanText, Settings, Speaker, Sunset, Volume2, VolumeX } from "lucide-react";
import "./ControlCenter.css";

type Icon = React.ComponentType<{ className?: string; strokeWidth?: number }>;

/* ---- Connections ------------------------------------------------------------- */

const WifiIcon: React.FC<{ bars?: number | null; off?: boolean }> = ({ bars = 5, off }) => {
  // Light up arcs by signal strength (0-5 bars mapped onto 3 arcs).
  const lit = off ? 0 : bars == null ? 3 : Math.max(1, Math.ceil((bars / 5) * 3));
  const arc = (i: number) => ({ opacity: i <= lit ? 1 : 0.3 });
  return (
    <svg className="cc-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M2 8.8a15 15 0 0 1 20 0" style={arc(3)} />
      <path d="M5.5 12.4a10 10 0 0 1 13 0" style={arc(2)} />
      <path d="M9 16a5 5 0 0 1 6 0" style={arc(1)} />
      <circle cx="12" cy="19.5" r="1.2" fill="currentColor" stroke="none" />
      {off && <path d="M3 3l18 18" />}
    </svg>
  );
};

const wifiCaption = (s: ConnectivityState) => (!s.wifi.on ? "Off" : s.wifi.ssid ?? (s.wired ? "Wired" : "Not connected"));

const bluetoothCaption = (s: ConnectivityState) =>
  !s.bluetooth.on ? "Off" : s.bluetooth.devices.length === 1 ? s.bluetooth.devices[0] : s.bluetooth.devices.length > 1 ? `${s.bluetooth.devices.length} devices` : "On";

const hotspotCaption = ({ hotspot }: QuickState) =>
  !hotspot ? "Nothing to share" : !hotspot.on ? "Off" : hotspot.clients > 0 ? `${hotspot.clients} connected` : "On";

/** The round icon switches it; the rest opens its list, or switches it as well. */
const Connection: React.FC<{
  label: string;
  caption: string;
  on: boolean;
  tone?: string;
  busy?: boolean;
  disabled?: boolean;
  onToggle: () => void;
  /** What the list holds: "networks". */
  list?: string;
  onOpen?: () => void;
  children: React.ReactNode;
}> = ({ label, caption, on, tone = "", busy, disabled, onToggle, list, onOpen, children }) => {
  const press = (run: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    run();
  };
  const flip = `Turn ${label} ${on ? "off" : "on"}`;
  return (
    <div className={`cc-connection ${on ? "on" : ""} ${tone} ${busy ? "busy" : ""}`} data-no-drag="true">
      <button type="button" role="switch" aria-checked={on} aria-label={label} title={flip} className="cc-badge" disabled={busy || disabled} onClick={press(onToggle)}>
        {children}
      </button>
      <button type="button" className="cc-connection-text" disabled={!onOpen && (busy || disabled)} title={onOpen ? `Show ${list}` : flip} aria-label={onOpen ? `${label} ${list}` : flip} onClick={press(onOpen ?? onToggle)}>
        <span className="cc-connection-label">{label}</span>
        <span className="cc-connection-caption">{caption}</span>
      </button>
      {onOpen && <ChevronRight className="cc-chevron" size={13} strokeWidth={2.4} />}
    </div>
  );
};

/* ---- One press each --------------------------------------------------------------- */

const Tile: React.FC<{ label: React.ReactNode; Icon: Icon; on?: boolean; tone?: string; busy?: boolean; title?: string; onPress: () => void }> = ({ label, Icon, on, tone = "", busy, title, onPress }) => (
  <button
    type="button"
    className={`cc-tile ${on ? "on" : ""} ${tone} ${busy ? "busy" : ""}`}
    aria-pressed={on}
    disabled={busy}
    title={title}
    onClick={(e) => {
      e.stopPropagation();
      onPress();
    }}
    data-no-drag="true"
  >
    <Icon className="cc-icon" strokeWidth={2.2} />
    <span>{label}</span>
  </button>
);

/** A record button: a dot in a ring, a square while it runs. */
const RecordIcon: React.FC<{ on: boolean }> = ({ on }) => (
  <svg className="cc-icon" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9.4" fill="none" stroke="currentColor" strokeWidth="2.2" />
    {on ? <rect x="8" y="8" width="8" height="8" rx="1.8" fill="currentColor" /> : <circle cx="12" cy="12" r="5" fill="#ff453a" />}
  </svg>
);
const Record: Icon = () => <RecordIcon on={false} />;
const StopRecord: Icon = () => <RecordIcon on />;

// The panel has to be gone before the screen is frozen for picking.
const PANEL_GONE_MS = 380;

type Wait = "wifi" | "bluetooth" | QuickName;
type List = "wifi" | "bluetooth" | "sound";

const PAGE_SPRING = { type: "spring" as const, stiffness: 430, damping: 38, mass: 0.9 };
const ROW_SPRING = { type: "spring" as const, stiffness: 420, damping: 34 };
/** A list comes in from the right and pushes the controls aside; Back undoes it. */
const page = (from: number) => {
  const away = { opacity: 0, x: from, scale: 0.97, filter: "blur(6px)" };
  return { initial: away, animate: { opacity: 1, x: 0, scale: 1, filter: "blur(0px)" }, exit: away };
};

/** The controls and their lists, one sliding over to the other. */
const Pages: React.FC<{ still: boolean | null; children: React.ReactNode }> = ({ still, children }) => (
  <div className="cc-pages">{still ? children : <AnimatePresence mode="popLayout" initial={false}>{children}</AnimatePresence>}</div>
);

export const ControlsView: React.FC<{
  onPeek: (peeking: boolean) => void;
  onOpenSettings: () => void;
  onCollapse: () => void;
  /** Snipping Tool or OBS is recording. */
  recording: Recording | null;
  onRecord: () => void;
  /** It needs the taller panel: for the last row, or a list. */
  onOpen: (open: boolean) => void;
}> = ({ onPeek, onOpenSettings, onCollapse, recording, onRecord, onOpen }) => {
  const [net, setNet] = useConnectivity();
  const [quick, setQuickState] = useState<QuickState | null>(null);
  const [volume, setVolumeState] = useState<VolumeState | null>(null);
  const [power, setPower] = useState<PowerPayload | null>(null);
  const [brightness, setBrightnessState] = useState<number | null>(null);
  const [list, setList] = useState<List | null>(null);
  const [more, setMore] = useState(false);
  const still = useReducedMotion();
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState<Wait | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    const mounted = <T,>(set: (value: T) => void) => (value: T) => void (isMounted && set(value));
    getQuick().then(mounted(setQuickState));
    getCurrentAudioDevice().then(mounted((d) => setOutput(d?.name ?? null)));
    getBrightness().then(mounted(setBrightnessState));
    getVolume().then(mounted(setVolumeState));
    getPowerState().then(mounted(setPower));
    const offs = [
      subscribeToQuick(mounted(setQuickState)),
      subscribeToAudioDevice(mounted((d) => setOutput(d.name))),
      subscribeToBrightness(mounted(setBrightnessState)),
      subscribeToVolumeChanged(mounted(setVolumeState)),
      subscribeToPower(mounted(setPower)),
    ];
    return () => {
      isMounted = false;
      offs.forEach((off) => off.then((fn) => fn()));
    };
  }, []);

  const endPeek = useRef<(() => void) | null>(null);
  const startPeek = () => {
    endPeek.current?.();
    // On the window: the drag usually ends off the slider.
    const ends = ["pointerup", "pointercancel", "blur"];
    const end = () => {
      ends.forEach((type) => window.removeEventListener(type, end));
      endPeek.current = null;
      onPeek(false);
    };
    ends.forEach((type) => window.addEventListener(type, end));
    endPeek.current = end;
    onPeek(true);
  };
  useEffect(() => () => endPeek.current?.(), []);

  const tall = more || list !== null;
  useEffect(() => {
    onOpen(tall);
    return () => onOpen(false);
  }, [tall, onOpen]);

  const wait = <T,>(what: Wait, change: Promise<T>, done: (state: T) => void) => {
    setBusy(what);
    setError(null);
    change
      .then(done)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(null));
  };
  const flipRadio = (kind: "wifi" | "bluetooth") => net && wait(kind, setRadio(kind, !net[kind].on), setNet);
  const flip = (name: QuickName, on: boolean) => wait(name, setQuick(name, !on), setQuickState);
  const failed = (e: unknown) => setError(String(e));

  const back = () => setList(null);
  if (list) {
    return (
      <Pages still={still}>
        <motion.div key={list} className="cc-page" {...page(56)} transition={PAGE_SPRING}>
          {list === "wifi" ? <WifiList onBack={back} onConnected={setNet} /> : list === "sound" ? <SoundView onBack={back} /> : <BluetoothList onBack={back} connected={net?.bluetooth.devices ?? []} />}
        </motion.div>
      </Pages>
    );
  }

  return (
    <Pages still={still}>
    <motion.div key="controls" className="cc-page cc-view" {...page(-40)} transition={PAGE_SPRING}>
      <div className="cc-top">
        <div className="cc-connections">
          {net?.wifi.available && (
            <Connection label="Wi-Fi" caption={wifiCaption(net)} on={net.wifi.on} busy={busy === "wifi"} onToggle={() => flipRadio("wifi")} list="networks" onOpen={() => setList("wifi")}>
              <WifiIcon bars={net.wifi.signal} off={!net.wifi.on} />
            </Connection>
          )}
          {net?.bluetooth.available && (
            <Connection label="Bluetooth" caption={bluetoothCaption(net)} on={net.bluetooth.on} busy={busy === "bluetooth"} onToggle={() => flipRadio("bluetooth")} list="devices" onOpen={() => setList("bluetooth")}>
              <Bluetooth className="cc-icon" strokeWidth={2.2} />
            </Connection>
          )}
          {quick && (
            <>
              <Connection label="Hotspot" caption={hotspotCaption(quick)} on={!!quick.hotspot?.on} tone="green" busy={busy === "hotspot"} disabled={!quick.hotspot} onToggle={() => flip("hotspot", !!quick.hotspot?.on)}>
                <RadioTower className="cc-icon" strokeWidth={2.2} />
              </Connection>
              <Connection label="Airplane" caption={quick.airplane ? "On" : "Off"} on={quick.airplane} tone="orange" busy={busy === "airplane"} onToggle={() => flip("airplane", quick.airplane)}>
                <Plane className="cc-icon" strokeWidth={2.2} />
              </Connection>
            </>
          )}
        </div>
        <div className="cc-bars">
          {volume && (
            <Bar
              className="cc-volume"
              label="Volume"
              caption={output ?? undefined}
              value={Math.round(volume.level * 100)}
              shown={volume.muted ? "Muted" : undefined}
              fill={volume.muted ? 0 : Math.round(volume.level * 100)}
              onChange={(v) => {
                setVolumeState({ ...volume, level: v / 100 });
                setVolume(v / 100);
              }}
              icon={
                <button type="button" className="cc-bar-icon" aria-label={volume.muted ? "Unmute" : "Mute"} title={volume.muted ? "Unmute" : "Mute"} onClick={() => toggleMute().then((v) => v && setVolumeState(v))}>
                  {volume.muted ? <VolumeX className="cc-icon" strokeWidth={2.2} /> : <Volume2 className="cc-icon" strokeWidth={2.2} />}
                </button>
              }
            >
              <button type="button" className="cc-bar-more" aria-label="Sound output" title="Where sound plays, and each app's volume" onClick={() => setList("sound")}>
                <Speaker size={14} strokeWidth={2.2} />
              </button>
            </Bar>
          )}
          {brightness !== null && (
            <Bar
              className="cc-brightness"
              label="Brightness"
              value={brightness}
              onPointerDown={startPeek}
              onChange={(v) => {
                setBrightnessState(v);
                setBrightness(v);
              }}
              icon={
                <span className="cc-bar-icon">
                  <SunIcon className="cc-icon" />
                </span>
              }
            />
          )}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {more && (
          <motion.div className="cc-tiles" initial={{ height: 0, opacity: 0 }} animate={{ height: 48, opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={ROW_SPRING}>
            <Tile
              label={recording ? <RecordingTime recording={recording} /> : "Record"}
              Icon={recording ? StopRecord : Record}
              on={!!recording}
              tone="red"
              title={recording ? "Stop recording" : "Record the screen with Snipping Tool, or with OBS when it is open"}
              onPress={onRecord}
            />
            <Tile
              label="Copy text"
              Icon={ScanText}
              title="Copy the text in anything on the screen"
              onPress={() => {
                onCollapse();
                setTimeout(() => textgrabStart(), PANEL_GONE_MS);
              }}
            />
            {quick && (
              <>
                <Tile
                  label="Night light"
                  Icon={Sunset}
                  on={!!quick.night}
                  tone="orange"
                  busy={busy === "night"}
                  title="Warmer colours for the evening"
                  onPress={() => (quick.night === null ? openSettingsPage("nightlight") : flip("night", quick.night))}
                />
                <Tile label="Dark mode" Icon={Moon} on={quick.dark} busy={busy === "dark"} onPress={() => flip("dark", quick.dark)} />
                <Tile label="Stay awake" Icon={Coffee} on={quick.awake} busy={busy === "awake"} title="Keep the screen on" onPress={() => flip("awake", quick.awake)} />
              </>
            )}
            <Tile label="Project" Icon={MonitorUp} title="Second screen: duplicate, extend..." onPress={() => runSystemCommand("project").catch(failed)} />
          </motion.div>
        )}
      </AnimatePresence>

      {error && <span className="cc-error" role="alert">{error}</span>}

      <div className="cc-foot">
        {power && (
          <span className={`cc-power ${power.charging ? "charging" : ""}`} title={power.charging ? "Charging" : "On battery"}>
            {power.charging ? <BatteryCharging className="cc-icon" strokeWidth={2.2} /> : <BatteryMedium className="cc-icon" strokeWidth={2.2} />}
            {power.percent}%
          </span>
        )}
        <StatsStrip />
        <button
          type="button"
          className="cc-more"
          onClick={(e) => {
            e.stopPropagation();
            setMore(!more);
          }}
          data-no-drag="true"
          aria-expanded={more}
        >
          {more ? "Less" : "More"}
          <ChevronDown size={13} strokeWidth={2.6} />
        </button>
        <button
          type="button"
          className="cc-gear"
          onClick={(e) => {
            e.stopPropagation();
            onOpenSettings();
          }}
          data-no-drag="true"
          aria-label="FLOAT settings"
          title="FLOAT settings"
        >
          <Settings className="cc-icon" strokeWidth={2} />
        </button>
      </div>
    </motion.div>
    </Pages>
  );
};
