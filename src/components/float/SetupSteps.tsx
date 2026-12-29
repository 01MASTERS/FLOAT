import React, { useEffect, useState } from "react";
import { getBridgeInfo, getNotificationAccess, openSettingsPage, openSettingsWindow, saveCompanionFiles } from "../../platform";
import type { BridgeInfo } from "../../platform";
import { DoneTick } from "./AppIcon";
import "./SetupSteps.css";

const KEY = "float_setup_step";
export const SETUP_STEPS = 3;
export const SETUP_CHECK_MS = 1500;

/** The step the setup is at (SETUP_STEPS: past the last), or null when it isn't
 *  on. Kept, because the panel closes when you go to the browser. */
export function setupStep(): number | null {
  try {
    const at = localStorage.getItem(KEY);
    return at === null ? null : Number(at);
  } catch {
    return null;
  }
}

export function saveSetupStep(step: number | null) {
  try {
    if (step === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(step));
  } catch {
    // It starts over the next time the panel opens.
  }
}

/** Whether what a step asks for is in place. The last one asks for nothing. */
export async function isSetupStepDone(step: number): Promise<boolean> {
  if (step === 0) return (await getBridgeInfo())?.extensionConnected ?? false;
  if (step === 1) return (await getNotificationAccess()) === true;
  return true;
}

const Item: React.FC<{ n?: number; title: string; text: string; action?: string; onAction?: () => void }> = ({ n, title, text, action, onAction }) => (
  <li className="setup-item">
    {n && <span className="setup-number">{n}</span>}
    <span className="setup-text">
      <strong>{title}</strong>
      <span>{text}</span>
    </span>
    {action && (
      <button type="button" className="chip" onClick={onAction} data-no-drag="true">
        {action}
      </button>
    )}
  </li>
);

const BrowserStep: React.FC = () => {
  const [copied, setCopied] = useState<"address" | "folder" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const copy = (what: "address" | "folder", text: Promise<string>) => {
    setError(null);
    text
      .then((t) => {
        if (what === "folder") setFolder(t);
        return navigator.clipboard.writeText(t);
      })
      .then(() => setCopied(what))
      .catch((e) => setError(String(e)));
  };
  return (
    <>
      {/* Browsers don't let other programs open this page. */}
      <Item
        n={1}
        title="Paste chrome://extensions into the address bar"
        text="In Chrome, Edge or Brave. Then turn on Developer mode there."
        action={copied === "address" ? "Copied" : "Copy address"}
        onAction={() => copy("address", Promise.resolve("chrome://extensions"))}
      />
      <Item
        n={2}
        title="Choose Load unpacked and paste the folder"
        text={error ?? folder ?? "It's in Documents › FLOAT. Keep it there: the browser needs it."}
        action={copied === "folder" ? "Copied" : "Copy folder"}
        onAction={() => copy("folder", saveCompanionFiles(false).then((dir) => `${dir}\\chrome-extension`))}
      />
      <Item n={3} title="That's all" text="Media tabs, downloads and unread Gmail follow. No key or password." />
    </>
  );
};

const RestStep: React.FC = () => {
  const [bridge, setBridge] = useState<BridgeInfo | null>(null);
  useEffect(() => {
    getBridgeInfo().then(setBridge);
  }, []);
  const agents = [bridge?.claudeFound && "Claude Code", bridge?.antigravityFound && "Antigravity"].filter(Boolean).join(" and ");
  return (
    <>
      <Item title={agents ? `${agents} found` : "AI agents"} text={agents ? "Their runs show in the Agents tab, step by step." : "Runs of Claude Code and Antigravity show up by themselves."} />
      <Item title="Bluetooth and Wi-Fi" text="Nothing to set up. Connect from the Controls tab." />
      <Item title="Calendar" text="Optional: add your calendar's private ICS link." action="Add" onAction={() => openSettingsWindow("calendar")} />
    </>
  );
};

const TITLES = ["Connect your browser", "Show your notifications", "The rest is ready"];
const STATES = [
  ["Waiting for the extension", "Connected"],
  ["Not allowed yet", "Allowed"],
];

/** The setup, inside the island: each step sees for itself when it's done. */
export const SetupSteps: React.FC<{ step: number; onStep: (step: number) => void }> = ({ step, onStep }) => {
  const [done, setDone] = useState(false);
  useEffect(() => {
    let isMounted = true;
    setDone(false);
    const check = () => isSetupStepDone(step).then((d) => isMounted && setDone(d));
    check();
    const id = setInterval(check, SETUP_CHECK_MS);
    return () => {
      isMounted = false;
      clearInterval(id);
    };
  }, [step]);

  return (
    <div className="view" onClick={(e) => e.stopPropagation()}>
      <div className="view-header">
        <span className="view-title">{TITLES[step]}</span>
        <span className="view-hint">{`${step + 1} of ${SETUP_STEPS}`}</span>
        {STATES[step] && (
          <span className={`setup-state ${done ? "done" : ""}`} role="status">
            {done ? <DoneTick /> : <span className="setup-waiting" />}
            {STATES[step][done ? 1 : 0]}
          </span>
        )}
        {step > 0 && (
          <button type="button" className="chip" onClick={() => onStep(step - 1)} data-no-drag="true">
            Back
          </button>
        )}
        <button type="button" className={`chip ${done ? "welcome-done" : ""}`} onClick={() => onStep(step + 1)} data-no-drag="true">
          {done ? "Continue" : "Skip"}
        </button>
      </div>
      <ol className="setup-list">
        {step === 0 && <BrowserStep />}
        {step === 1 && (
          <>
            <Item
              n={1}
              title="Turn on Notification access"
              text="Then FLOAT in the list below it. Windows asks this of every app that reads them."
              action="Open Windows Settings"
              onAction={() => openSettingsPage("privacy-notifications")}
            />
            <Item n={2} title="That's all" text="Messages, mail and calls pop up here. They never leave this PC." />
          </>
        )}
        {step === 2 && <RestStep />}
      </ol>
    </div>
  );
};
