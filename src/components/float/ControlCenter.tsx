import React, { useEffect, useRef, useState } from "react";
import {
  ConnectivityState,
  getBrightness,
  getCurrentAudioDevice,
  getPowerState,
  setBrightness,
  subscribeToAudioDevice,
  subscribeToBrightness,
  getVolume,
  openSettingsPage,
  PowerPayload,
  setRadio,
  setVolume,
  subscribeToPower,
  subscribeToVolumeChanged,
  toggleMute,
  VolumeState,
} from "../../platform";
import { useConnectivity } from "./useConnectivity";
import { SunIcon } from "./StatusHud";
import { BluetoothList, SoundView, WifiList } from "./NetworkLists";
import { StatsStrip } from "./Widgets";
import { Bluetooth, ChevronRight, Moon, Settings, Volume2, VolumeX } from "lucide-react";
import "./ControlCenter.css";

/* ---- Icons ---------------------------------------------------------------- */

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

const BluetoothIcon: React.FC = () => <Bluetooth className="cc-icon" strokeWidth={2.2} />;

const SpeakerIcon: React.FC<{ muted: boolean }> = ({ muted }) =>
  muted ? <VolumeX className="cc-icon" strokeWidth={2.2} /> : <Volume2 className="cc-icon" strokeWidth={2.2} />;

const MoonIcon: React.FC = () => <Moon className="cc-icon" fill="currentColor" strokeWidth={0} />;

/* ---- Radio toggling --------------------------------------------------------- */

function useRadioToggle(state: ConnectivityState | null, update: (s: ConnectivityState) => void) {
  const [busy, setBusy] = useState<"wifi" | "bluetooth" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = (kind: "wifi" | "bluetooth") => {
    if (!state || busy) return;
    setBusy(kind);
    setError(null);
    setRadio(kind, !state[kind].on)
      .then(update)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(null));
  };
  return { toggle, busy, error };
}

const wifiCaption = (s: ConnectivityState) => (!s.wifi.on ? "Off" : s.wifi.ssid ?? (s.wired ? "Wired" : "Not connected"));

const bluetoothCaption = (s: ConnectivityState) =>
  !s.bluetooth.on
    ? "Off"
    : s.bluetooth.devices.length === 1
    ? s.bluetooth.devices[0]
    : s.bluetooth.devices.length > 1
    ? `${s.bluetooth.devices.length} devices`
    : "On";

/* ---- Controls tab ------------------------------------------------------------- */

const Switch: React.FC<{ on: boolean; onToggle: () => void; label: string; disabled?: boolean }> = ({
  on,
  onToggle,
  label,
  disabled,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    className={`float-setting-switch ${on ? "checked" : ""} ${disabled ? "disabled" : ""}`}
    disabled={disabled}
    onClick={(e) => {
      e.stopPropagation();
      onToggle();
    }}
    data-no-drag="true"
  >
    <span className="float-setting-switch-handle" />
  </button>
);

const ListLink: React.FC<{ label: string; onOpen: () => void }> = ({ label, onOpen }) => (
  <button
    type="button"
    className="cc-link indented"
    onClick={(e) => {
      e.stopPropagation();
      onOpen();
    }}
    data-no-drag="true"
  >
    <span>{label}</span>
    <ChevronRight size={12} strokeWidth={2.4} />
  </button>
);

export const ControlsView: React.FC<{ focusActive: boolean; onPeek: (peeking: boolean) => void; onOpenSettings: () => void }> = ({
  focusActive,
  onPeek,
  onOpenSettings,
}) => {
  const [state, update] = useConnectivity();
  const { toggle, busy, error } = useRadioToggle(state, update);
  const [volume, setVolumeState] = useState<VolumeState | null>(null);
  const [power, setPower] = useState<PowerPayload | null>(null);
  const [brightness, setBrightnessState] = useState<number | null>(null);
  const [list, setList] = useState<"wifi" | "bluetooth" | "sound" | null>(null);
  const [output, setOutput] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    getCurrentAudioDevice().then((d) => isMounted && setOutput(d?.name ?? null));
    const unlistenOutput = subscribeToAudioDevice((d) => isMounted && setOutput(d.name));
    getBrightness().then((b) => isMounted && setBrightnessState(b));
    const unlistenBrightness = subscribeToBrightness((b) => isMounted && setBrightnessState(b));
    getVolume().then((v) => isMounted && setVolumeState(v));
    getPowerState().then((p) => isMounted && setPower(p));
    const unlistenVolume = subscribeToVolumeChanged((v) => isMounted && setVolumeState(v));
    const unlistenPower = subscribeToPower((p) => isMounted && setPower(p));
    return () => {
      isMounted = false;
      unlistenVolume.then((fn) => fn());
      unlistenOutput.then((fn) => fn());
      unlistenBrightness.then((fn) => fn());
      unlistenPower.then((fn) => fn());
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

  if (list === "wifi") {
    return <WifiList onBack={() => setList(null)} onConnected={update} />;
  }
  if (list === "sound") {
    return <SoundView onBack={() => setList(null)} />;
  }
  if (list === "bluetooth") {
    return <BluetoothList onBack={() => setList(null)} connected={state?.bluetooth.devices ?? []} />;
  }

  return (
    <div className="cc-view">
      <div className="cc-column">
        {state?.wifi.available && (
          <div className="cc-card">
            <div className="cc-card-head">
              <span className={`cc-badge ${state.wifi.on ? "on" : ""}`}>
                <WifiIcon bars={state.wifi.signal} off={!state.wifi.on} />
              </span>
              <div className="cc-card-title">
                <span>Wi-Fi</span>
                <span className="cc-card-caption">{wifiCaption(state)}</span>
              </div>
              <Switch on={state.wifi.on} onToggle={() => toggle("wifi")} label="Wi-Fi" disabled={busy === "wifi"} />
            </div>
            <ListLink label="Networks" onOpen={() => setList("wifi")} />
          </div>
        )}
        {state?.bluetooth.available && (
          <div className="cc-card">
            <div className="cc-card-head">
              <span className={`cc-badge ${state.bluetooth.on ? "on" : ""}`}>
                <BluetoothIcon />
              </span>
              <div className="cc-card-title">
                <span>Bluetooth</span>
                <span className="cc-card-caption">{bluetoothCaption(state)}</span>
              </div>
              <Switch
                on={state.bluetooth.on}
                onToggle={() => toggle("bluetooth")}
                label="Bluetooth"
                disabled={busy === "bluetooth"}
              />
            </div>
            {state.bluetooth.devices.length > 1 && (
              <ul className="cc-device-list">
                {state.bluetooth.devices.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
            <ListLink label="Devices" onOpen={() => setList("bluetooth")} />
          </div>
        )}
        {error && <span className="cc-error">{error}</span>}
        <StatsStrip />
      </div>

      <div className="cc-column">
        {volume && (
          <div className="cc-card">
            <div className="cc-card-head">
              <button
                type="button"
                className={`cc-badge ${volume.muted ? "" : "on"}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMute().then((v) => v && setVolumeState(v));
                }}
                data-no-drag="true"
                aria-label={volume.muted ? "Unmute" : "Mute"}
              >
                <SpeakerIcon muted={volume.muted} />
              </button>
              <input
                className="cc-slider"
                type="range"
                min={0}
                max={100}
                value={Math.round(volume.level * 100)}
                onChange={(e) => {
                  const level = Number(e.target.value) / 100;
                  setVolumeState({ ...volume, level });
                  setVolume(level);
                }}
                onClick={(e) => e.stopPropagation()}
                data-no-drag="true"
                aria-label="Volume"
                style={{ "--cc-fill": `${volume.muted ? 0 : Math.round(volume.level * 100)}%` } as React.CSSProperties}
              />
              <span className="cc-value">{volume.muted ? "Muted" : Math.round(volume.level * 100)}</span>
            </div>
            <ListLink label={output ?? "Sound output"} onOpen={() => setList("sound")} />
          </div>
        )}
        {brightness !== null && (
          <div className="cc-card cc-brightness">
            <div className="cc-card-head">
              <span className="cc-badge sun">
                <SunIcon className="cc-icon" />
              </span>
              <input
                className="cc-slider"
                type="range"
                min={0}
                max={100}
                value={brightness}
                onPointerDown={startPeek}
                onChange={(e) => {
                  const level = Number(e.target.value);
                  setBrightnessState(level);
                  setBrightness(level);
                }}
                onClick={(e) => e.stopPropagation()}
                data-no-drag="true"
                aria-label="Brightness"
                style={{ "--cc-fill": `${brightness}%`, "--cc-color": "#ffd60a" } as React.CSSProperties}
              />
              <span className="cc-value">{brightness}</span>
            </div>
          </div>
        )}
        <div className="cc-card-row">
          {power && (
            <div className="cc-card cc-mini">
              <span className="cc-mini-value">{power.percent}%</span>
              <span className="cc-card-caption">{power.charging ? "Charging" : "Battery"}</span>
            </div>
          )}
          <button
            type="button"
            className={`cc-card cc-mini cc-mini-button ${focusActive ? "on" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              openSettingsPage("quiethours");
            }}
            data-no-drag="true"
            title="Windows doesn't let apps change Focus; opens its settings"
          >
            <span className="cc-mini-value">
              <MoonIcon /> Focus
            </span>
            <span className="cc-card-caption">{focusActive ? "On" : "Off"}</span>
          </button>
          <button
            type="button"
            className="cc-card cc-mini cc-mini-button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenSettings();
            }}
            data-no-drag="true"
          >
            <span className="cc-mini-value">
              <Settings className="cc-icon" strokeWidth={2.2} /> FLOAT
            </span>
            <span className="cc-card-caption">Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
};
