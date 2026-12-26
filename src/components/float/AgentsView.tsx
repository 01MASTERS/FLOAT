import React, { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleDashed, X } from "lucide-react";
import { AntigravityTaskItem, dismissAntigravityTask, TaskStep } from "../../platform";
import { AGENT_NAME, AgentIcon, agentOf, AgentPet } from "./AgentMark";
import { Elapsed } from "./Elapsed";
import "./AgentsView.css";

// Clockwise from the top left.
const DOTS = [[4, 4], [11, 4], [11, 11], [4, 11]];

/** Four dots taking turns: the step being worked on. */
const WorkingDots: React.FC = () => (
  <svg className="agents-dots" width="15" height="15" viewBox="0 0 15 15" role="img" aria-label="In progress">
    {DOTS.map(([x, y], turn) => (
      <circle key={turn} cx={x} cy={y} r="2.2" style={{ animationDelay: `${turn * 0.25 - 1}s` }} />
    ))}
  </svg>
);

/** A solid disc with the tick cut out of it. */
const DoneTick: React.FC = () => (
  <svg width="15" height="15" viewBox="0 0 15 15" role="img" aria-label="Done">
    <circle cx="7.5" cy="7.5" r="7" fill="currentColor" />
    <path d="M4.5 7.8l2.1 2.1 4-4.3" fill="none" stroke="#000" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const StepIcon: React.FC<{ status: TaskStep["status"] | "failed" }> = ({ status }) => {
  switch (status) {
    case "completed":
      return <DoneTick />;
    case "in_progress":
      return <WorkingDots />;
    case "failed":
      return <CircleAlert size={15} strokeWidth={2.2} aria-label="Failed" />;
    default:
      return <CircleDashed size={15} strokeWidth={2} aria-label="Not started" />;
  }
};

/** 940, "245k", "1.2M". */
const short = (n: number) => (n < 1000 ? String(n) : n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);

/** What Claude Code, Antigravity and your builds are doing, step by step. */
export const AgentsView: React.FC<{ tasks: AntigravityTaskItem[]; onOpenStatus: () => void }> = ({ tasks, onOpenStatus }) => {
  const [picked, setPicked] = useState<string | null>(null);
  const run = tasks.find((t) => t.id === picked) ?? tasks[0];

  // Keep the step being worked on in sight as the list moves along.
  const current = useRef<HTMLLIElement>(null);
  const doing = run?.steps.findIndex((s) => s.status === "in_progress") ?? -1;
  useEffect(() => {
    current.current?.scrollIntoView({ block: "center" });
  }, [run?.id, doing]);

  const statusLink = (
    <button type="button" className="view-action" onClick={onOpenStatus} data-no-drag="true">
      Live status
    </button>
  );

  if (!run) {
    return (
      <div className="view">
        <div className="view-header">
          <span className="view-title">Agents</span>
          {statusLink}
        </div>
        <div className="view-empty">
          <span className="agents-idle-pets">
            <AgentPet agent="claude" height={24} />
            <AgentPet agent="antigravity" height={24} />
          </span>
          <span>Nothing running</span>
          <span>Claude Code and Antigravity show up here, step by step, as soon as they start.</span>
        </div>
      </div>
    );
  }

  const running = run.status === "running";
  const completed = run.steps.filter((s) => s.status === "completed").length;
  const agent = agentOf(run.id);
  // The agent stopped with steps still open: it may need you, or forgot to tick them.
  const leftOpen = run.status === "done" && completed < run.steps.length;
  // A run without a list or a percentage has nowhere to walk to yet.
  const along = run.status === "done" && !leftOpen ? 1 : run.progress ?? 0;
  const pct = run.progress != null ? `${Math.round(run.progress * 100)}%` : "Running";

  return (
    <div className={`view agents-view agent-${agent}`}>
      <div className="view-header">
        <span className="view-title">Agents</span>
        {tasks.length > 1 && (
          <div className="agents-runs" role="tablist" aria-label="Runs">
            {tasks.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === run.id}
                className={`agents-run ${t.id === run.id ? "active" : ""} ${t.status}`}
                onClick={() => setPicked(t.id)}
                title={t.title}
                data-no-drag="true"
              >
                <AgentIcon agent={agentOf(t.id)} size={12} />
                <span className="agents-run-name">{t.title}</span>
              </button>
            ))}
          </div>
        )}
        {statusLink}
      </div>

      <div className="agents-head">
        <span className="agents-badge">
          <AgentIcon agent={agent} size={14} />
          {AGENT_NAME[agent]}
        </span>
        <span className="agents-title" title={run.title}>{run.title}</span>
        <Elapsed since={run.startedAt} until={running ? null : run.updatedAt} className="agents-elapsed" />
        <span className={`agents-count ${leftOpen ? "" : run.status}`}>
          {leftOpen ? `Your turn · ${completed} of ${run.steps.length}` : run.status === "done" ? "Done" : run.status === "failed" ? "Failed" : run.steps.length > 0 ? `${completed} of ${run.steps.length}` : pct}
        </span>
        {!running && (
          <button type="button" className="agents-dismiss" onClick={() => dismissAntigravityTask(run.id)} aria-label={`Remove ${run.title}`} data-no-drag="true">
            <X size={12} strokeWidth={2.4} />
          </button>
        )}
      </div>

      {/* The pet walks the track as steps get done. */}
      <div className="agents-track" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(along * 100)}>
        <span className="agents-track-fill" style={{ transform: `scaleX(${along})` }} />
        <span className="agents-walker" style={{ left: `calc((100% - 27px) * ${along})` }}>
          <AgentPet key={run.status} agent={agent} mood={running ? "working" : run.status === "done" ? "done" : "failed"} height={20} lively />
        </span>
      </div>

      <ul className="agents-steps" data-no-drag="true">
        {run.steps.map((step, i) => {
          const active = running && step.status === "in_progress";
          return (
            <li key={i} ref={i === doing ? current : undefined} className={`agents-step ${step.status}`}>
              <StepIcon status={step.status === "in_progress" && !running ? "pending" : step.status} />
              <span className="agents-step-text">
                {step.title}
                {active && run.detail && <span className="agents-step-detail">{run.detail}</span>}
              </span>
            </li>
          );
        })}
        {run.steps.length === 0 && (
          <li className={`agents-step ${running ? "in_progress" : "completed"}`}>
            <StepIcon status={running ? "in_progress" : run.status === "failed" ? "failed" : "completed"} />
            <span className="agents-step-text">{run.detail || (running ? "Working" : "Finished")}</span>
          </li>
        )}
      </ul>

      {!!run.tokens && (
        <div className="agents-usage">
          <span title="Read and written since your request. What the agent re-read from its cache isn't counted.">
            <strong>{short(run.tokens)}</strong> tokens {running ? "so far" : "used"}
          </span>
          {!!run.context && (
            <span title="Everything the agent keeps in mind in this conversation">
              <strong>{short(run.context)}</strong> in conversation
            </span>
          )}
        </div>
      )}
    </div>
  );
};
