import React from "react";
import "./Letters.css";

/** Text that writes itself, letter by letter. Key it by the text to replay. */
export const Letters: React.FC<{ text: string; className?: string; delay?: number; every?: number }> = ({ text, className = "", delay = 120, every = 22 }) => (
  <span className={`letters ${className}`} role="text" aria-label={text}>
    {[...text].map((letter, i) => (
      <span key={i} aria-hidden="true" style={{ animationDelay: `${delay + i * every}ms` }}>
        {letter}
      </span>
    ))}
  </span>
);
