import React, { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, CircleDashed, LoaderCircle, X } from "lucide-react";
import { AntigravityTaskItem, dismissAntigravityTask, TaskStep } from "../../platform";
import "./AgentsView.css";

/** Who is doing the work; anything else comes from your own scripts. */
export function agentName(taskId: string): string {
  return taskId.startsWith("claude:") ? "Claude" : taskId.startsWith("agy:") ? "Antigravity" : "Build";
}

const StepIcon: React.FC<{ status: TaskStep["status"] | "failed" }> = ({ status }) => {
  switch (status) {
    case "completed":
      return <CircleCheck size={15} strokeWidth={2.2} aria-label="Done" />;
    case "in_progress":
      return <LoaderCircle size={15} strokeWidth={2.4} className="agents-spin" aria-label="In progress" />;
    case "failed":
      return <CircleAlert size={15} strokeWidth={2.2} aria-label="Failed" />;
    default:
      return <CircleDashed size={15} strokeWidth={2} aria-label="Not started" />;
  }
};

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
          <span>Nothing running</span>
          <span>Claude Code and Antigravity show up here, step by step, as soon as they start.</span>
        </div>
      </div>
    );
  }

  const running = run.status === "running";
  const completed = run.steps.filter((s) => s.status === "completed").length;
  const pct = run.progress != null ? `${Math.round(run.progress * 100)}%` : "Running";

  return (
    <div className="view agents-view">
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
                <span className="agents-run-dot" />
                <span className="agents-run-name">{t.title}</span>
              </button>
            ))}
          </div>
        )}
        {statusLink}
      </div>

      <div className="agents-head">
        <span className={`agents-badge ${agentName(run.id).toLowerCase()}`}>{agentName(run.id)}</span>
        <span className="agents-title" title={run.title}>{run.title}</span>
        <span className={`agents-count ${run.status}`}>
          {run.status === "done" ? "Done" : run.status === "failed" ? "Failed" : run.steps.length > 0 ? `${completed} of ${run.steps.length}` : pct}
        </span>
        {!running && (
          <button type="button" className="agents-dismiss" onClick={() => dismissAntigravityTask(run.id)} aria-label={`Remove ${run.title}`} data-no-drag="true">
            <X size={12} strokeWidth={2.4} />
          </button>
        )}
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
    </div>
  );
};
