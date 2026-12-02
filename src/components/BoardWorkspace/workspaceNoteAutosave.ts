interface PendingSave {
  write(): Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  queued?: Promise<void>;
}

const pendingSaves = new Map<string, PendingSave>();

export function scheduleWorkspaceNoteAutosave(
  key: string,
  write: () => Promise<void>,
  delay = 500
): void {
  const pending = pendingSaves.get(key) ?? { write };
  pending.write = write;
  clearTimeout(pending.timer);
  pending.timer = setTimeout(() => {
    void flushWorkspaceNoteAutosave(key).catch(console.error);
  }, delay);
  pendingSaves.set(key, pending);
}

export function flushWorkspaceNoteAutosave(key: string): Promise<void> {
  const pending = pendingSaves.get(key);
  if (!pending) return Promise.resolve();
  if (pending.timer === undefined) return pending.queued ?? Promise.resolve();

  clearTimeout(pending.timer);
  pending.timer = undefined;

  // The writer reads the latest draft when it starts, after any earlier write.
  const queued = (pending.queued ?? Promise.resolve()).then(pending.write, pending.write);
  pending.queued = queued;
  const cleanup = () => {
    if (pending.queued === queued && pending.timer === undefined) pendingSaves.delete(key);
  };
  void queued.then(cleanup, cleanup);
  return queued;
}
