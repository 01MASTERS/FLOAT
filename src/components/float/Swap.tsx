import React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

const ease = [0.2, 0.8, 0.2, 1] as const;

/** What a switch at the top of a view changes: the old part leaves as the new
 *  one arrives, from the side of the choice. `at` is its place in the switch. */
export const Swap: React.FC<{ at: number; name?: string; children: React.ReactNode }> = ({ at, name = "", children }) => {
  const still = useReducedMotion();
  if (still) return <div className="swap">{children}</div>;
  const side = at === 0 ? -14 : 14;
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.div
        key={`${at}${name}`}
        className="swap"
        initial={{ opacity: 0, x: side, filter: "blur(4px)" }}
        animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
        exit={{ opacity: 0, x: side, filter: "blur(4px)", transition: { duration: 0.14, ease } }}
        transition={{ duration: 0.3, ease }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
};
