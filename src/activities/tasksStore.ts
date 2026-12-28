import { useSyncExternalStore } from "react";
import { saveToDisk } from "../services/persist";
import { countToday } from "../services/day";

/** A simple local to-do list, stored only on this PC. */
export interface Task {
  id: string;
  title: string;
  done: boolean;
  createdAt: number;
  /** When to be reminded (Unix ms), if at all. */
  due?: number;
  /** It has been. */
  reminded?: boolean;
}

const STORAGE_KEY = "float_tasks_v1";
const MAX_TASKS = 200;

function load(): Task[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t.id === "string" && typeof t.title === "string")
      .map((t) => ({ id: t.id, title: t.title, done: !!t.done, createdAt: Number(t.createdAt) || 0, ...(Number(t.due) > 0 && { due: Number(t.due), reminded: !!t.reminded }) }));
  } catch {
    return [];
  }
}

let tasks: Task[] = load();
const listeners = new Set<() => void>();

function set(next: Task[]) {
  tasks = next;
  try {
    const json = JSON.stringify(tasks);
    localStorage.setItem(STORAGE_KEY, json);
    saveToDisk(STORAGE_KEY, json);
  } catch {
    // Storage full or unavailable; keep the in-memory list.
  }
  listeners.forEach((l) => l());
}

export const taskList = {
  all: () => tasks,
  add(title: string, due?: number) {
    const trimmed = title.trim().slice(0, 200);
    if (!trimmed) return;
    const task: Task = { id: crypto.randomUUID(), title: trimmed, done: false, createdAt: Date.now(), ...(due && { due }) };
    set([task, ...tasks].slice(0, MAX_TASKS));
  },
  updateTitle(id: string, title: string) {
    const trimmed = title.trim().slice(0, 200);
    if (!trimmed) return;
    set(tasks.map((t) => (t.id === id ? { ...t, title: trimmed } : t)));
  },
  updateTask(id: string, updates: Partial<Task>) {
    set(tasks.map((t) => (t.id === id ? { ...t, ...updates } : t)));
  },
  toggle(id: string) {
    const task = tasks.find((t) => t.id === id);
    if (task) countToday({ tasks: task.done ? -1 : 1 });
    set(tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  },
  remove(id: string) {
    set(tasks.filter((t) => t.id !== id));
  },
  clearDone() {
    set(tasks.filter((t) => !t.done));
  },
};

export const updateTask = (id: string, updates: Partial<Task>) => taskList.updateTask(id, updates);

export function useTasks(): Task[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => tasks
  );
}
