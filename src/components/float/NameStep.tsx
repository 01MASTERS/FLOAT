import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { NAME_MAX } from "../../services/settings";
import { Letters } from "./Letters";
import "./NameStep.css";

const HELLO_MS = 1900;
const MEET_MS = 2300;
const SPARKS = Array.from({ length: 16 }, (_, i) => i);
const step = {
  initial: { opacity: 0, y: 14, filter: "blur(8px)" },
  animate: { opacity: 1, y: 0, filter: "blur(0px)" },
  exit: { opacity: 0, y: -14, filter: "blur(8px)" },
  transition: { duration: 0.34, ease: [0.2, 0.8, 0.2, 1] as const },
};

/** The very first thing FLOAT does: say hello and ask what to call you. */
export const NameStep: React.FC<{ onDone: (name: string) => void }> = ({ onDone }) => {
  const [phase, setPhase] = useState<"hello" | "ask" | "meet">("hello");
  const [name, setName] = useState("");
  const clean = name.trim();

  useEffect(() => {
    if (phase === "ask") return;
    const id = setTimeout(() => (phase === "hello" ? setPhase("ask") : onDone(clean)), phase === "hello" ? HELLO_MS : MEET_MS);
    return () => clearTimeout(id);
    // Only a new phase restarts the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  return (
    <div className="view name-step">
      <span className={`name-glow ${phase}`} aria-hidden="true" />
      <AnimatePresence mode="wait">
        {phase === "hello" && (
          <motion.div key="hello" className="name-center" {...step}>
            <Letters text="Hi. I'm FLOAT." className="name-big" every={55} />
          </motion.div>
        )}
        {phase === "ask" && (
          <motion.form
            key="ask"
            className="name-center"
            {...step}
            onSubmit={(e) => {
              e.preventDefault();
              if (clean) setPhase("meet");
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Letters text="What should I call you?" className="name-question" />
            <span className="name-field">
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                maxLength={NAME_MAX}
                placeholder="Your name"
                aria-label="Your name"
                autoComplete="off"
                spellCheck={false}
                data-no-drag="true"
              />
              <button type="submit" className={clean ? "ready" : ""} disabled={!clean} aria-label="Continue" data-no-drag="true">
                <ArrowRight size={18} strokeWidth={2.4} />
              </button>
            </span>
            <button type="button" className="name-skip" onClick={() => onDone("")} data-no-drag="true">
              Skip. It only ever stays on this PC
            </button>
          </motion.form>
        )}
        {phase === "meet" && (
          <motion.div key="meet" className="name-center" {...step}>
            <span className="name-question">Nice to meet you,</span>
            <span className="name-meet">
              <Letters text={clean} className="name-big name-shine" every={45} delay={160} />
              {SPARKS.map((i) => (
                <i key={i} className="name-spark" style={{ "--turn": `${i * (360 / SPARKS.length)}deg`, "--far": `${70 + (i % 4) * 26}px` } as React.CSSProperties} />
              ))}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
