import React, { useState } from "react";
import { ShelfView } from "./Shelf";
import { ClipboardView } from "./ClipboardView";
import { Swap } from "./Swap";

type TraySection = "shelf" | "clipboard";

/** Things you're holding on to: parked files and recent copies. */
export const TrayView: React.FC = () => {
  const [section, setSection] = useState<TraySection>("shelf");

  return (
    <div className="tray-view">
      <div className="segmented tray-switch" role="tablist" aria-label="Tray section">
        {(["shelf", "clipboard"] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={section === s}
            className={section === s ? "active" : ""}
            onClick={(e) => {
              e.stopPropagation();
              setSection(s);
            }}
            data-no-drag="true"
          >
            {s === "shelf" ? "Files" : "Clipboard"}
          </button>
        ))}
      </div>
      <Swap at={section === "shelf" ? 0 : 1}>{section === "shelf" ? <ShelfView /> : <ClipboardView />}</Swap>
    </div>
  );
};

export default TrayView;
