import React, { useCallback, useEffect, useState } from "react";
import {
  Bluetooth,
  Gamepad2,
  Headphones,
  Keyboard,
  Loader2,
  Mouse,
  Smartphone,
  Speaker,
} from "lucide-react";
import {
  BluetoothDeviceInfo,
  bluetoothSetConnected,
  ConnectivityState,
  getBluetoothDevices,
  getWifiNetworks,
  openSettingsPage,
  wifiConnect,
  WifiNetwork,
} from "../../platform";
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
              <SignalBars bars={n.signal} />
              <span className="nl-name">{n.ssid}</span>
              {n.secured && <LockIcon />}
              <span className="nl-state">
                {busy === n.ssid ? "Connecting…" : n.connected ? "Connected" : ""}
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

/** Paired Bluetooth devices with direct native connect/disconnect. */
export const BluetoothList: React.FC<{ onBack: () => void; connected: string[] }> = ({ onBack, connected }) => {
  const [devices, setDevices] = useState<BluetoothDeviceInfo[] | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(() => {
    setRefreshing(true);
    getBluetoothDevices()
      .then((list) => {
        setDevices(list);
        setError(null);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setRefreshing(false));
  }, []);

  // Refresh whenever the connected set changes.
  const connectedKey = connected.join("|");
  useEffect(() => {
    let cancelled = false;
    getBluetoothDevices().then((list) => !cancelled && setDevices(list));
    return () => {
      cancelled = true;
    };
  }, [connectedKey]);

  const toggleDevice = (d: BluetoothDeviceInfo) => {
    const key = d.address || d.name;
    if (busyKey) return;
    setBusyKey(key);
    setError(null);
    bluetoothSetConnected(d.address, d.name, !d.connected)
      .then((list) => setDevices(list))
      .catch((e) => setError(String(e)))
      .finally(() => setBusyKey(null));
  };

  return (
    <div className="nl-view">
      <Header
        title="Bluetooth"
        onBack={onBack}
        right={
          <span className="nl-right-group">
            <button
              type="button"
              className="nl-action"
              disabled={refreshing || busyKey !== null}
              onClick={(e) => {
                e.stopPropagation();
                load();
              }}
              data-no-drag="true"
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <button
              type="button"
              className="nl-action muted"
              onClick={(e) => {
                e.stopPropagation();
                openSettingsPage("bluetooth");
              }}
              data-no-drag="true"
            >
              Pair…
            </button>
          </span>
        }
      />
      {error && <div className="nl-error">{error}</div>}
      <div className="nl-list">
        {devices === null && <div className="nl-empty">Looking for devices…</div>}
        {devices?.length === 0 && <div className="nl-empty">No paired devices yet</div>}
        {devices?.map((d) => {
          const key = d.address || d.name;
          const isBusy = busyKey === key;
          return (
            <button
              key={key}
              type="button"
              className={`nl-row nl-bt-row ${d.connected ? "connected" : ""}`}
              disabled={busyKey !== null}
              title={d.connected ? `Disconnect ${d.name}` : `Connect to ${d.name}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleDevice(d);
              }}
              data-no-drag="true"
            >
              <BluetoothTypeIcon type={d.deviceType} connected={d.connected} />
              <span className="nl-name">{d.name}</span>
              <span className="nl-state">
                {isBusy ? (
                  <span className="nl-busy">
                    <Loader2 size={11} className="nl-spin" />
                    {d.connected ? "Disconnecting…" : "Connecting…"}
                  </span>
                ) : d.connected ? (
                  d.battery != null ? `Connected · ${d.battery}%` : "Connected"
                ) : (
                  "Connect"
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
