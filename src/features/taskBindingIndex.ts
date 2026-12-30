import { bindingRef, TaskBindingRef } from './taskBindingRef';

export function refKey(ref: TaskBindingRef) {
  return ref.path + '\0' + ref.blockId;
}

// This is a hint for navigation, never authority for a write. The writer
// resolves the actual item again in the fresh parsed board inside transact().
export class TaskBindingIndex {
  private boards = new Map<string, Map<string, TaskBindingRef>>();
  private byTask = new Map<string, Set<string>>();
  private bySource = new Map<string, Set<string>>();
  private listeners = new Map<string, Set<() => void>>();

  observe(ref: TaskBindingRef, listener: () => void) {
    const key = refKey(ref);
    const listeners = this.listeners.get(key) ?? new Set<() => void>();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(key);
    };
  }

  update(path: string, text: string) {
    if (!text.includes('[kanban-task:: [[')) {
      if (this.boards.has(path)) this.remove(path);
      return;
    }
    const next = new Map<string, TaskBindingRef>();
    const row = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+(\[kanban-task:: \[\[[^\r\n]+?\]\]\])[ \t]*\r?$/gm;
    let match: RegExpExecArray;
    while ((match = row.exec(text))) {
      const ref = bindingRef(match[1]);
      if (ref) next.set(refKey(ref), ref);
    }
    const previous = this.boards.get(path);
    if (previous?.size === next.size && [...next.keys()].every(key => previous.has(key))) return;
    if (previous) this.remove(path);
    if (!next.size) return;
    this.boards.set(path, next);
    for (const [key, ref] of next) {
      let boards = this.byTask.get(key);
      if (!boards) this.byTask.set(key, boards = new Set());
      boards.add(path);
      let ids = this.bySource.get(ref.path);
      if (!ids) this.bySource.set(ref.path, ids = new Set());
      ids.add(ref.blockId);
      this.listeners.get(key)?.forEach(listener => listener());
    }
  }

  remove(path: string) {
    const previous = this.boards.get(path);
    if (!previous) return;
    for (const [key, ref] of previous) {
      const boards = this.byTask.get(key);
      boards.delete(path);
      this.listeners.get(key)?.forEach(listener => listener());
      if (boards.size) continue;
      this.byTask.delete(key);
      const ids = this.bySource.get(ref.path);
      ids.delete(ref.blockId);
      if (!ids.size) this.bySource.delete(ref.path);
    }
    this.boards.delete(path);
  }

  targets(ref: TaskBindingRef): ReadonlySet<string> | undefined { return this.byTask.get(refKey(ref)); }
  ids(path: string): ReadonlySet<string> | undefined { return this.bySource.get(path); }
  refs(board: string) { return this.boards.get(board); }
  clear() { this.boards.clear(); this.byTask.clear(); this.bySource.clear(); this.listeners.clear(); }
}
