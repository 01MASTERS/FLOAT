import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyCode } from "../../platform";

/** Copies the one-time code of a message, wherever the message shows. */
export const CopyCode: React.FC<{ code: string; className: string; hidden?: boolean }> = ({ code, className, hidden = false }) => {
  const [copied, setCopied] = useState(false);
  const Icon = copied ? Check : Copy;
  return (
    <button
      type="button"
      className={className}
      onClick={(e) => {
        e.stopPropagation();
        copyCode(code).then(setCopied);
      }}
      title={copied ? undefined : "Copy this code"}
      data-no-drag="true"
    >
      <Icon size={12} strokeWidth={2.4} />
      {copied ? "Copied" : hidden ? "Copy code" : `Copy ${code}`}
    </button>
  );
};
