import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bluetooth,
  Gamepad2,
  Headphones,
  Keyboard,
  Loader2,
  Monitor,
  Mouse,
  Smartphone,
  Speaker,
  VolumeX,
} from "lucide-react";
import {
  AudioOutput,
  BluetoothDeviceInfo,
  bluetoothSetConnected,
  ConnectivityState,
  getAudioMixer,
  getAudioOutputs,
  getBluetoothDevices,
  getNearbyBluetooth,
  getSpatialFormats,
  getWifiNetworks,
  MixerApp,
  NearbyBluetoothDevice,
  openSettingsPage,
  pairBluetooth,
  setAppVolume,
  setAudioOutput,
  setSpatialFormat,
  SpatialFormat,
  subscribeToAudioDevice,
  wifiConnect,
  WifiNetwork,
} from "../../platform";
import { AppIcon } from "./AppIcon";
import { Bar } from "./Bar";
import { Swap } from "./Swap";
import "./NetworkLists.css";

const Header: React.FC<{ title: string; onBack: () => void; right?: React.ReactNode }> = ({ title, onBack, right }) => (
  <div className="nl-header">
    <button
      type="button"
      className="nl-back"
      onClick={(e) => {
        e.stopPropagation();
        onBack();
      }}
      data-no-drag="true"
      aria-label="Back to controls"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="m15 5-7 7 7 7" />
      </svg>
    </button>
    <span className="nl-title">{title}</span>
    <span className="nl-right">{right}</span>
  </div>
);

const SignalBars: React.FC<{ bars: number }> = ({ bars }) => (
  <span className="nl-bars" aria-label={`${bars} of 5 bars`}>
    {[1, 2, 3, 4].map((i) => (
      <span key={i} className={bars >= i + 1 || (i === 1 && bars >= 1) ? "on" : ""} style={{ height: 3 + i * 2.5 }} />
    ))}
  </span>
);

const LockIcon = () => (
  <svg className="nl-lock" viewBox="0 0 24 24" fill="currentColor">
    <path d="M17 9V7A5 5 0 0 0 7 7v2H5v12h14V9h-2zm-8-2a3 3 0 0 1 6 0v2H9V7z" />
  </svg>
);

/** Nearby Wi-Fi networks; click to join (asks for a password when needed). */
export const WifiList: React.FC<{ onBack: () => void; onConnected: (s: ConnectivityState) => void }> = ({
  onBack,
  onConnected,
}) => {
  const [networks, setNetworks] = useState<WifiNetwork[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [askPassword, setAskPassword] = useState<string | null>(null);
  const [password, setPassword] = useState("");

  const load = useCallback((rescan: boolean) => {
    setScanning(rescan);
    getWifiNetworks(rescan)
      .then((list) => {
        setNetworks(list);
        setError(null);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setScanning(false));
  }, []);

  // Show the last known list instantly, then refresh with a real scan.
  useEffect(() => {
    getWifiNetworks(false)
      .then(setNetworks)
      .catch(() => {})
      .finally(() => load(true));
  }, [load]);

  const connect = (ssid: string, pass?: string) => {
    setBusy(ssid);
    setError(null);
    wifiConnect(ssid, pass)
      .then((state) => {
        setAskPassword(null);
        setPassword("");
        onConnected(state);
        load(false);
      })
      .catch((e) => {
        if (String(e).includes("password-required")) {
          setAskPassword(ssid);
          if (pass) setError("That password didn't work");
        } else {
          setError(String(e));
        }
      })
      .finally(() => setBusy(null));
  };

  return (
    <div className="nl-view">
      <Header
        title="Wi-Fi"
        onBack={onBack}
        right={
          <button
            type="button"
            className="nl-action"
            disabled={scanning}
            onClick={(e) => {
              e.stopPropagation();
              load(true);
            }}
            data-no-drag="true"
          >
            {scanning ? "Scanning…" : "Refresh"}
          </button>
        }
      />
      {error && <div className="nl-error">{error}</div>}
      <div className="nl-list">
        {networks === null && <div className="nl-empty">Looking for networks…</div>}
        {networks?.length === 0 && !scanning && <div className="nl-empty">No networks found</div>}
        {networks?.some((n) => n.saved) && (
          <div className="nl-note">
            Location is off, so Windows only tells FLOAT which networks it knows.
            <button
              type="button"
              className="nl-action"
              onClick={(e) => {
                e.stopPropagation();
                openSettingsPage("privacy-location");
              }}
              data-no-drag="true"
            >
              Turn it on
            </button>
          </div>
        )}
        {networks?.map((n) => (
          <div key={n.ssid} className={`nl-row-wrap ${askPassword === n.ssid ? "open" : ""}`}>
            <button
              type="button"
              className={`nl-row ${n.connected ? "connected" : ""}`}
              disabled={busy !== null}
              onClick={(e) => {
                e.stopPropagation();
                if (!n.connected) connect(n.ssid);
              }}
              data-no-drag="true"
            >
              {!n.saved && <SignalBars bars={n.signal} />}
              <span className="nl-name">{n.ssid}</span>
              {n.secured && !n.saved && <LockIcon />}
              <span className="nl-state">
                {busy === n.ssid ? "Connecting…" : n.connected ? "Connected" : n.saved ? "Saved" : ""}
              </span>
            </button>
            {askPassword === n.ssid && (
              <form
                className="nl-password"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (password) connect(n.ssid, password);
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <input
                  type="password"
                  autoFocus
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  data-no-drag="true"
                  aria-label={`Password for ${n.ssid}`}
                />
                <button type="submit" disabled={!password || busy !== null} data-no-drag="true">
                  Join
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setAskPassword(null);
                    setPassword("");
                    setError(null);
                  }}
                  data-no-drag="true"
                >
                  Cancel
                </button>
              </form>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

const BluetoothTypeIcon: React.FC<{ type?: string; connected: boolean }> = ({ type, connected }) => {
  const cls = `nl-bt-icon ${connected ? "on" : ""}`;
  switch (type) {
    case "headphones":
      return <Headphones size={14} strokeWidth={2.1} className={cls} />;
    case "speaker":
      return <Speaker size={14} strokeWidth={2.1} className={cls} />;
    case "keyboard":
      return <Keyboard size={14} strokeWidth={2.1} className={cls} />;
    case "mouse":
      return <Mouse size={14} strokeWidth={2.1} className={cls} />;
    case "controller":
      return <Gamepad2 size={14} strokeWidth={2.1} className={cls} />;
    case "phone":
      return <Smartphone size={14} strokeWidth={2.1} className={cls} />;
    default:
      return <Bluetooth size={14} strokeWidth={2.1} className={cls} />;
  }
};

const outputIcon = (name: string) => (/head|earphone|airpod|buds|hands-free/i.test(name) ? Headphones : /hdmi|display|nvidia|monitor/i.test(name) ? Monitor : Speaker);

/** Windows' "Speakers (Realtek Audio)" in two lines. */
const outputName = (name: string) => /^(.+?) \((.+)\)$/.exec(name)?.slice(1) ?? [name];

// The mixer is read again this often while it is on screen.
const MIXER_EVERY_MS = 1500;

/** One app's volume; its icon mutes it. */
const MixerBar: React.FC<{ app: MixerApp; onChange: (change: { level?: number; muted?: boolean }) => void }> = ({ app, onChange }) => {
  const percent = Math.round(app.level * 100);
  return (
    <Bar
      className=""
      label={app.name}
      value={percent}
      shown={app.muted ? "Muted" : undefined}
      fill={app.muted ? 0 : percent}
      onChange={(v) => onChange({ level: v / 100 })}
      icon={
        <button
          type="button"
          className={`mixer-icon ${app.muted ? "muted" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            onChange({ muted: !app.muted });
          }}
          aria-label={`${app.muted ? "Unmute" : "Mute"} ${app.name}`}
          title={app.muted ? "Unmute" : "Mute"}
        >
          {app.id === "system" ? <Speaker size={17} strokeWidth={2} /> : <AppIcon appId={app.id} appName={app.name} size={22} />}
          {app.muted && <VolumeX className="mixer-muted" size={11} strokeWidth={2.8} />}
        </button>
      }
    />
  );
};

/** The volume flyout of the system tray, one thing at a time: where sound plays, or each app's volume. */
export const SoundView: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const [tab, setTab] = useState<"output" | "apps">("output");
  const [outputs, setOutputs] = useState<AudioOutput[] | null>(null);
  const [spatial, setSpatial] = useState<SpatialFormat[]>([]);
  const [mixer, setMixer] = useState<MixerApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changedAt = useRef(0);

  useEffect(() => {
    let isMounted = true;
    const loadMixer = () => {
      const asked = Date.now();
      // An answer from before your last move would pull the slider back.
      getAudioMixer().then((apps) => isMounted && asked - changedAt.current > 400 && setMixer(apps));
    };
    // Another device has its own list, formats and app volumes.
    const load = () => {
      getAudioOutputs().then((list) => isMounted && setOutputs(list));
      getSpatialFormats().then((list) => isMounted && setSpatial(list));
      loadMixer();
    };
    load();
    const timer = setInterval(loadMixer, MIXER_EVERY_MS);
    const unlisten = subscribeToAudioDevice(load);
    return () => {
      isMounted = false;
      clearInterval(timer);
      unlisten.then((fn) => fn());
    };
  }, []);

  const attempt = <T,>(change: Promise<T>, done: (result: T) => void) => {
    setError(null);
    change.then(done).catch((e) => setError(String(e)));
  };

  return (
    <div className="nl-view">
      <Header
        title="Sound"
        onBack={onBack}
        right={
          <div className="segmented" role="tablist" aria-label="Sound">
            {(["output", "apps"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={tab === t ? "active" : ""}
                onClick={(e) => {
                  e.stopPropagation();
                  setTab(t);
                }}
                data-no-drag="true"
              >
                {t === "output" ? "Output" : "Apps"}
              </button>
            ))}
          </div>
        }
      />
      {error && <div className="nl-error" role="alert">{error}</div>}
      <Swap at={tab === "output" ? 0 : 1}>
      {tab === "apps" ? (
        <div key="apps" className="nl-list sound-grid">
          {mixer?.length === 0 && <div className="nl-empty">No app is playing sound</div>}
          {mixer?.map((app) => (
            <MixerBar
              key={app.id}
              app={app}
              onChange={(change) => {
                changedAt.current = Date.now();
                setMixer((apps) => apps && apps.map((x) => (x.id === app.id ? { ...x, ...change } : x)));
                setAppVolume(app.id, change);
              }}
            />
          ))}
        </div>
      ) : (
        <>
          <div key="output" className="nl-list sound-grid" role="radiogroup" aria-label="Output">
            {outputs?.length === 0 && <div className="nl-empty">No sound devices found</div>}
            {outputs?.map((o) => {
              const Icon = outputIcon(o.name);
              const [label, maker] = outputName(o.name);
              return (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={o.isDefault}
                  title={o.name}
                  className={`cc-connection sound-output ${o.isDefault ? "on" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!o.isDefault) attempt(setAudioOutput(o.id), setOutputs);
                  }}
                  data-no-drag="true"
                >
                  <span className="cc-badge">
                    <Icon size={15} strokeWidth={2.1} />
                  </span>
                  <span className="cc-connection-text">
                    <span className="cc-connection-label">{label}</span>
                    {maker && <span className="cc-connection-caption">{maker}</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="sound-foot">
            {spatial.length > 0 && (
              <>
                <span>Spatial sound</span>
                <div className="sound-formats" role="radiogroup" aria-label="Spatial sound">
                  {spatial.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      role="radio"
                      aria-checked={f.isActive}
                      className={`chip ${f.isActive ? "on" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!f.isActive) attempt(setSpatialFormat(f.id), setSpatial);
                      }}
                      data-no-drag="true"
                    >
                      {f.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            <button
              type="button"
              className="nl-action muted"
              onClick={(e) => {
                e.stopPropagation();
                openSettingsPage("sound");
              }}
              data-no-drag="true"
            >
              Sound settings
            </button>
          </div>
        </>
      )}
      </Swap>
    </div>
  );
};

const BusyLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="nl-busy">
    <Loader2 size={11} className="nl-spin" />
    {children}
  </span>
);

/** What a device's row says when nothing is happening to it. */
function bluetoothState(d: BluetoothDeviceInfo): string {
  if (d.connected) return d.battery != null ? `Connected · ${d.battery}%` : "Connected";
  return d.connectable ? "Connect" : "Not connected";
}

/** Paired Bluetooth devices: a click connects or disconnects, right here. */
export const BluetoothList: React.FC<{ onBack: () => void; connected: string[] }> = ({ onBack, connected }) => {
  const [devices, setDevices] = useState<BluetoothDeviceInfo[] | null>(null);
  const [busy, setBusy] = useState<{ key: string; connecting: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // Refresh whenever the connected set changes. A device that connected on
  // its own also settles any earlier complaint about it.
  const connectedKey = connected.join("|");
  useEffect(() => {
    let cancelled = false;
    getBluetoothDevices().then((list) => {
      if (cancelled) return;
      setDevices(list);
      setError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [connectedKey]);

  const toggleDevice = (d: BluetoothDeviceInfo) => {
    setBusy({ key: d.address || d.name, connecting: !d.connected });
    setError(null);
    bluetoothSetConnected(d.address, d.name, !d.connected)
      .then(setDevices)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(null));
  };

  if (adding) {
    return (
      <BluetoothPairing
        onBack={() => setAdding(false)}
        onPaired={(list) => {
          setDevices(list);
          setAdding(false);
        }}
      />
    );
  }

  return (
    <div className="nl-view">
      <Header
        title="Bluetooth"
        onBack={onBack}
        right={
          <button
            type="button"
            className="nl-action"
            disabled={busy !== null}
            onClick={(e) => {
              e.stopPropagation();
              setAdding(true);
            }}
            data-no-drag="true"
          >
            Add device
          </button>
        }
      />
      {error && <div className="nl-error" role="alert">{error}</div>}
      <div className="nl-list">
        {devices === null && <div className="nl-empty">Looking for devices…</div>}
        {devices?.length === 0 && <div className="nl-empty">No paired devices yet</div>}
        {devices?.map((d) => {
          const key = d.address || d.name;
          return (
            <button
              key={key}
              type="button"
              className={`nl-row nl-bt-row ${d.connected ? "connected" : ""}`}
              disabled={busy !== null || !d.connectable}
              title={
                !d.connectable
                  ? `${d.name} connects by itself when it's on`
                  : d.connected
                  ? `Disconnect ${d.name}`
                  : `Connect to ${d.name}`
              }
              onClick={(e) => {
                e.stopPropagation();
                toggleDevice(d);
              }}
              data-no-drag="true"
            >
              <span className={`bt-signal ${busy?.key === key && busy.connecting ? "searching" : ""}`}>
                <BluetoothTypeIcon type={d.deviceType} connected={d.connected || (busy?.key === key && busy.connecting)} />
              </span>
              <span className="nl-name">{d.name}</span>
              <span className="nl-state">
                {busy?.key === key ? (
                  <BusyLabel>{busy.connecting ? "Connecting…" : "Disconnecting…"}</BusyLabel>
                ) : (
                  bluetoothState(d)
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

/** Devices in pairing mode nearby; a click pairs one. */
const BluetoothPairing: React.FC<{ onBack: () => void; onPaired: (devices: BluetoothDeviceInfo[]) => void }> = ({
  onBack,
  onPaired,
}) => {
  const [found, setFound] = useState<NearbyBluetoothDevice[] | null>(null);
  const [pairing, setPairing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const search = useCallback(() => {
    setFound(null);
    setError(null);
    getNearbyBluetooth()
      .then(setFound)
      .catch((e) => {
        setFound([]);
        setError(String(e));
      });
  }, []);
  useEffect(search, [search]);

  const pair = (d: NearbyBluetoothDevice) => {
    setPairing(d.id);
    setError(null);
    pairBluetooth(d.id)
      .then(onPaired)
      .catch((e) => {
        // Codes have to be compared by a person, which Windows has a screen for.
        if (String(e).includes("needs-code")) openSettingsPage("bluetooth");
        else setError(String(e));
      })
      .finally(() => setPairing(null));
  };

  return (
    <div className="nl-view">
      <Header
        title="Add device"
        onBack={onBack}
        right={
          <button
            type="button"
            className="nl-action"
            disabled={found === null || pairing !== null}
            onClick={(e) => {
              e.stopPropagation();
              search();
            }}
            data-no-drag="true"
          >
            {found === null ? "Searching…" : "Search again"}
          </button>
        }
      />
      {error && <div className="nl-error" role="alert">{error}</div>}
      <div className="nl-list">
        {found === null && <div className="nl-empty">Put the device in pairing mode. This takes about 30 seconds.</div>}
        {found?.length === 0 && !error && <div className="nl-empty">Nothing in pairing mode nearby</div>}
        {found?.map((d) => (
          <button
            key={d.id}
            type="button"
            className="nl-row nl-bt-row"
            disabled={pairing !== null}
            onClick={(e) => {
              e.stopPropagation();
              pair(d);
            }}
            data-no-drag="true"
          >
            <span className={`bt-signal ${pairing === d.id ? "searching" : ""}`}>
              <BluetoothTypeIcon connected={pairing === d.id} />
            </span>
            <span className="nl-name">{d.name}</span>
            <span className="nl-state">{pairing === d.id ? <BusyLabel>Pairing…</BusyLabel> : "Pair"}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
