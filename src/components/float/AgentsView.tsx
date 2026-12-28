import React, { useEffect, useRef, useState } from "react";
import { Bot, CircleAlert, CircleDashed, CircleMinus, FileText, Globe, Hourglass, ListChecks, MessageCircleQuestion, MessageSquareText, Pencil, ScrollText, Search, Sparkles, Terminal, Wrench, X } from "lucide-react";
import { AntigravityTaskItem, dismissAntigravityTask, LogLine, TaskStep } from "../../platform";
import { AGENT_NAME, AgentIcon, agentOf, AgentPet } from "./AgentMark";
import { DoneTick } from "./AppIcon";
import { Elapsed, formatElapsed } from "./Elapsed";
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

const StepIcon: React.FC<{ status: TaskStep["status"] | "failed" }> = ({ status }) => {
  switch (status) {
    case "completed":
      return <DoneTick />;
    case "in_progress":
      return <WorkingDots />;
    case "failed":
      return <CircleAlert size={15} strokeWidth={2.2} aria-label="Failed" />;
    case "skipped":
      return <CircleMinus size={15} strokeWidth={2} aria-label="Not ticked off" />;
    default:
      return <CircleDashed size={15} strokeWidth={2} aria-label="Not started" />;
  }
};

const LOG_ICONS: Record<LogLine["kind"], React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  say: MessageSquareText,
  run: Terminal,
  read: FileText,
  edit: Pencil,
  search: Search,
  web: Globe,
  agent: Bot,
  ask: MessageCircleQuestion,
  tool: Wrench,
};

// As agents.rs writes it: its turn is over, but a job it started isn't.
const WAITING = "Waiting for: ";

/** What it is doing this very moment, or how it ended. */
const NowLine: React.FC<{ run: AntigravityTaskItem; doing?: LogLine; children?: React.ReactNode }> = ({ run, doing, children }) => {
  const log = run.log ?? [];
  const running = run.status === "running";
  const waiting = running && !!run.detail?.startsWith(WAITING);
  const said = log.filter((l) => l.kind === "say").pop();
  const [Icon, text] = waiting
    ? [Hourglass, run.detail]
    : doing
    ? [LOG_ICONS[doing.kind], doing.text]
    : running
    ? [Sparkles, run.detail && log.length === 0 ? run.detail : "Thinking…"]
    : run.question
    ? [MessageCircleQuestion, run.question]
    : run.status === "failed"
    ? [CircleAlert, run.detail || "It didn't finish"]
    : [MessageSquareText, said?.text ?? "Finished"];
  return (
    <div className={`agents-now ${running ? "running" : run.question ? "asks" : run.status}`} aria-live="polite">
      <Icon size={13} strokeWidth={2.2} />
      <span className="agents-now-text" title={text ?? undefined}>{text}</span>
      {doing && <Elapsed since={doing.at} className="agents-log-time" />}
      {children}
    </div>
  );
};

/** Everything it did since you asked, the latest first. */
const RunLog: React.FC<{ log: LogLine[] }> = ({ log }) => (
  <ul className="agents-log" data-no-drag="true">
    {[...log].reverse().map((line, i) => {
      const Icon = line.failed ? CircleAlert : LOG_ICONS[line.kind];
      const took = line.endedAt === null ? null : line.endedAt - line.at;
      return (
        <li key={log.length - i} className={`agents-log-line ${line.kind} ${line.failed ? "failed" : ""} ${took === null ? "going" : ""}`}>
          <Icon size={12} strokeWidth={2.2} />
          <span className="agents-log-text" title={line.text}>{line.text}</span>
          {took === null ? <Elapsed since={line.at} className="agents-log-time" /> : took >= 1000 && <span className="agents-log-time">{formatElapsed(took)}</span>}
        </li>
      );
    })}
  </ul>
);

/** 940, "245k", "1.2M". */
const short = (n: number) => (n < 1000 ? String(n) : n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);

/** What Claude Code, Antigravity and your builds are doing, step by step. */
export const AgentsView: React.FC<{ tasks: AntigravityTaskItem[]; onOpenStatus: () => void }> = ({ tasks, onOpenStatus }) => {
  const [picked, setPicked] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const run = tasks.find((t) => t.id === picked) ?? tasks[0];

  // Keep the step being worked on in sight as the list moves along.
  const current = useRef<HTMLLIElement>(null);
  const doing = run?.steps.findIndex((s) => s.status === "in_progress") ?? -1;
  useEffect(() => {
    current.current?.scrollIntoView({ block: "center" });
  }, [run?.id, doing, showLog]);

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
  // Finished is finished, whatever it forgot to tick off; with a question for
  // you it has only got as far as its list says.
  const finished = run.status === "done" && !run.question;
  // A run without a list or a percentage has nowhere to walk to yet.
  const along = finished ? 1 : run.progress ?? 0;
  const pct = run.progress != null ? `${Math.round(run.progress * 100)}%` : "Running";
  const log = run.log ?? [];
  const nowDoing = running ? log.filter((l) => l.endedAt === null).pop() : undefined;
  const logOpen = log.length > 0 && (showLog || run.steps.length === 0);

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
        <span className={`agents-count ${run.question ? "asks" : run.status}`}>
          {run.question ? "Your turn" : run.status === "done" ? "Done" : run.status === "failed" ? "Failed" : run.steps.length > 0 ? `${completed} of ${run.steps.length}` : pct}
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
          <AgentPet key={run.status} agent={agent} mood={finished ? "done" : run.status === "failed" ? "failed" : "working"} height={20} lively={!run.question} />
        </span>
      </div>

      <NowLine key={run.id} run={run} doing={nowDoing}>
        {log.length > 0 && run.steps.length > 0 && (
          <button type="button" className="agents-log-toggle" onClick={() => setShowLog(!showLog)} aria-pressed={showLog} data-no-drag="true">
            {showLog ? <ListChecks size={12} strokeWidth={2.2} /> : <ScrollText size={12} strokeWidth={2.2} />}
            {showLog ? "Steps" : "Log"}
          </button>
        )}
      </NowLine>

      {logOpen ? (
        <RunLog log={log.filter((l) => l !== nowDoing)} />
      ) : (
        <ul className="agents-steps" data-no-drag="true">
          {run.steps.map((step, i) => (
            <li key={i} ref={i === doing ? current : undefined} className={`agents-step ${step.status}`}>
              <StepIcon status={step.status === "in_progress" && !running ? "pending" : step.status} />
              <span className="agents-step-text">{step.title}</span>
            </li>
          ))}
        </ul>
      )}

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
