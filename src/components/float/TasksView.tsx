import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { BellRing, Check, CheckCircle2, X } from "lucide-react";
import { parseWhen, whenText } from "../../services/when";
import { Task, taskList, useTasks } from "../../activities/tasksStore";
import { NotesView } from "./NotesView";
import { Swap } from "./Swap";
import "./TasksView.css";

export type TasksMode = "tasks" | "notes";
const MODE_KEY = "float_tasks_mode_v1";

function loadMode(): TasksMode {
  try {
    return localStorage.getItem(MODE_KEY) === "notes" ? "notes" : "tasks";
  } catch {
    return "tasks";
  }
}

/**
 * Tasks and Quick Notes share a tab: a to-do list (type, Enter, tick off)
 * and a scratchpad. Opens on whichever was used last.
 */
export const TasksView: React.FC<{ mode?: TasksMode; noteId?: string | null }> = ({ mode: requested, noteId = null }) => {
  const tasks = useTasks();
  const [draft, setDraft] = useState("");
  const [mode, setModeState] = useState<TasksMode>(() => requested ?? loadMode());
  const draftDue = parseWhen(draft, new Date()).due;
  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);

  const setMode = (next: TasksMode) => {
    setModeState(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Not remembered.
    }
  };

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [shakeTaskId, setShakeTaskId] = useState<string | null>(null);
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    };
  }, []);
  const editInputRef = useRef<HTMLInputElement>(null);

  const startEdit = (task: Task) => {
    setEditingTaskId(task.id);
    setEditTitle(task.title);
    setTimeout(() => {
      if (editInputRef.current) {
        editInputRef.current.focus();
        // Ready to add to it, not to write over it.
        editInputRef.current.setSelectionRange(task.title.length, task.title.length);
      }
    }, 0);
  };

  const cancelEdit = () => {
    setEditingTaskId(null);
    setEditTitle("");
  };

  const commitEdit = (task: Task) => {
    const trimmed = editTitle.trim().slice(0, 200);
    if (!trimmed) {
      setShakeTaskId(task.id);
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = setTimeout(() => setShakeTaskId(null), 400);
      cancelEdit();
      return;
    }
    if (trimmed !== task.title) {
      const { title, due } = parseWhen(trimmed, new Date());
      taskList.updateTask(task.id, due ? { title, due, reminded: false } : { title });
    }
    cancelEdit();
  };

  const handleEditKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, task: Task) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit(task);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit();
    }
  };

  return (
    <div className="view tasks-view">
      <div className="view-header">
        <div className="segmented" role="tablist" aria-label="Tasks or notes">
          {(["tasks", "notes"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className={mode === m ? "active" : ""}
              onClick={(e) => {
                e.stopPropagation();
                setMode(m);
              }}
              data-no-drag="true"
            >
              {m === "tasks" ? "Tasks" : "Notes"}
            </button>
          ))}
        </div>
        {mode === "tasks" && (
          <span className="view-hint">{tasks.length === 0 ? "" : open.length === 0 ? "All done" : `${open.length} to do`}</span>
        )}
        {mode === "tasks" && done.length > 0 && (
          <button
            type="button"
            className="view-action"
            onClick={(e) => {
              e.stopPropagation();
              taskList.clearDone();
            }}
            data-no-drag="true"
          >
            Clear done
          </button>
        )}
      </div>

      <Swap at={mode === "tasks" ? 0 : 1}>
      {mode === "notes" ? (
        <NotesView focusNoteId={noteId} />
      ) : (
        <>
          <form
            className="task-add"
            onSubmit={(e) => {
              e.preventDefault();
              const { title, due } = parseWhen(draft, new Date());
              if (!title) return;
              taskList.add(title, due ?? undefined);
              setDraft("");
            }}
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Add a task, like “call mom at 6pm”"
              maxLength={120}
              data-no-drag="true"
              spellCheck={false}
            />
            {draftDue && (
              <span className="task-due">
                <BellRing size={11} strokeWidth={2.4} />
                {whenText(draftDue, new Date())}
              </span>
            )}
          </form>

          {tasks.length === 0 ? (
            <div className="view-empty tasks-empty">
              <CheckCircle2 size={22} strokeWidth={1.8} />
              <span className="tasks-empty-title">No tasks yet</span>
              <span>Type above to keep a thought for later</span>
            </div>
          ) : (
            <div className="task-list scroll-area">
              <AnimatePresence initial={false}>
                {open.map((t) => {
                  const isEditing = editingTaskId === t.id;
                  const isShaking = shakeTaskId === t.id;

                  return (
                    <motion.div
                      key={t.id}
                      className={`task-row ${isShaking ? "task-shake" : ""}`}
                      layout
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      transition={{ duration: 0.18, ease: "easeOut" }}
                    >
                      <button
                        type="button"
                        className="task-check"
                        onClick={(e) => {
                          e.stopPropagation();
                          taskList.toggle(t.id);
                        }}
                        data-no-drag="true"
                        aria-label="Mark done"
                      />
                      {isEditing ? (
                        <input
                          ref={editInputRef}
                          className="task-inline-edit"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onBlur={() => commitEdit(t)}
                          onKeyDown={(e) => handleEditKeyDown(e, t)}
                          maxLength={200}
                          data-no-drag="true"
                        />
                      ) : (
                        <span
                          className="task-title"
                          onDoubleClick={() => startEdit(t)}
                          title="Double-click to edit"
                        >
                          {t.title}
                        </span>
                      )}
                      {t.due && !isEditing && (
                        <button
                          type="button"
                          className={`task-due ${t.due <= Date.now() ? "over" : ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            taskList.updateTask(t.id, { due: undefined, reminded: undefined });
                          }}
                          title="Click to remove the reminder"
                          data-no-drag="true"
                        >
                          <BellRing size={11} strokeWidth={2.4} />
                          {whenText(t.due, new Date())}
                        </button>
                      )}
                      <button
                        type="button"
                        className="task-delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          taskList.remove(t.id);
                        }}
                        data-no-drag="true"
                        aria-label="Delete task"
                      >
                        <X size={12} strokeWidth={2.4} />
                      </button>
                    </motion.div>
                  );
                })}
              </AnimatePresence>

              {done.length > 0 && (
                <div className="tasks-done-group">
                  <span className="tasks-done-header">Completed</span>
                  {done.map((t) => (
                    <div key={t.id} className="task-row is-done">
                      <button
                        type="button"
                        className="task-check checked"
                        onClick={(e) => {
                          e.stopPropagation();
                          taskList.toggle(t.id);
                        }}
                        data-no-drag="true"
                        aria-label="Mark undone"
                      >
                        <Check size={10} strokeWidth={3} />
                      </button>
                      <span className="task-title">{t.title}</span>
                      <button
                        type="button"
                        className="task-delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          taskList.remove(t.id);
                        }}
                        data-no-drag="true"
                        aria-label="Delete task"
                      >
                        <X size={12} strokeWidth={2.4} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
      </Swap>
    </div>
  );
};

export default TasksView;
