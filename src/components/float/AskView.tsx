import React from "react";
import { answerClaudeAsk, ClaudeAsk } from "../../platform";
import { AgentIcon } from "./AgentMark";
import { asksTo } from "./useNews";
import "./AskView.css";

/** What Claude asks to do, in full, and your answer to it. */
export const AskView: React.FC<{ asks: ClaudeAsk[] }> = ({ asks }) => {
  const [ask] = asks;
  const answer = (allow: boolean | null) => () => void answerClaudeAsk(ask.id, allow);
  return (
    <div className="view ask-view agent-claude">
      <div className="view-header">
        <AgentIcon agent="claude" size={15} />
        <span className="view-title">{asksTo(ask.tool)}</span>
        {ask.folder && <span className="ask-folder">in {ask.folder}</span>}
        {asks.length > 1 && <span className="view-hint">{asks.length - 1} more after this</span>}
      </div>
      <pre className="ask-what scroll-area" data-no-drag="true" tabIndex={0}>
        {ask.what}
      </pre>
      <div className="ask-buttons">
        {ask.cut && <span className="ask-note">There is more than fits here, so read it in Claude.</span>}
        <button type="button" className="status-hud-btn" onClick={answer(null)} data-no-drag="true" title="Leave it to Claude's own window">
          Answer in Claude
        </button>
        <button type="button" className="status-hud-btn" onClick={answer(false)} data-no-drag="true">
          Deny
        </button>
        {!ask.cut && (
          <button type="button" className="status-hud-btn primary" onClick={answer(true)} data-no-drag="true">
            Allow
          </button>
        )}
      </div>
    </div>
  );
};
