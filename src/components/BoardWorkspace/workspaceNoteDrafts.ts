import type { App, TFile } from 'obsidian';

import type { WorkspaceNoteSnapshot } from '../../helpers/workspaceNotes';

export type WorkspaceNoteDraftState = 'editing' | 'conflict' | 'orphaned' | 'error' | 'saved';

export interface WorkspaceNoteDraftRecord {
  key: string;
  cardId: string;
  cardIdentity: string;
  cardTitleRaw: string;
  notePath: string;
  file: TFile;
  snapshot?: WorkspaceNoteSnapshot;
  latestSnapshot?: WorkspaceNoteSnapshot;
  textBeforeReconcile?: string;
  text: string;
  editing: boolean;
  loading: boolean;
  saving: boolean;
  status?: WorkspaceNoteDraftState;
  statusMessage?: string;
  conflictReason?: string;
  latestMissing?: boolean;
  updatedAt: number;
  releaseDraftGuard?: () => void;
}

interface WorkspaceNoteDraftStore {
  records: Map<string, WorkspaceNoteDraftRecord>;
  listeners: Set<() => void>;
}

const storesByApp = new WeakMap<App, WeakMap<TFile, WorkspaceNoteDraftStore>>();
let draftSequence = 0;

function getStore(app: App, board: TFile): WorkspaceNoteDraftStore {
  let boardStores = storesByApp.get(app);
  if (!boardStores) {
    boardStores = new WeakMap();
    storesByApp.set(app, boardStores);
  }

  let store = boardStores.get(board);
  if (!store) {
    store = { records: new Map(), listeners: new Set() };
    boardStores.set(board, store);
  }
  return store;
}

function notify(store: WorkspaceNoteDraftStore): void {
  store.listeners.forEach((listener) => listener());
}

export function createWorkspaceNoteDraftKey(): string {
  draftSequence++;
  return `workspace-note-${Date.now().toString(36)}-${draftSequence.toString(36)}`;
}

export function getWorkspaceNoteDrafts(app: App, board: TFile): WorkspaceNoteDraftRecord[] {
  return Array.from(getStore(app, board).records.values());
}

export function getWorkspaceNoteDraft(app: App, board: TFile, key: string): WorkspaceNoteDraftRecord | undefined {
  return getStore(app, board).records.get(key);
}

export function findWorkspaceNoteDraftByFile(
  app: App,
  board: TFile,
  file: TFile
): WorkspaceNoteDraftRecord | undefined {
  return getWorkspaceNoteDrafts(app, board).find((draft) => draft.file === file);
}

export function upsertWorkspaceNoteDraft(
  app: App,
  board: TFile,
  draft: WorkspaceNoteDraftRecord
): void {
  const store = getStore(app, board);
  store.records.set(draft.key, draft);
  notify(store);
}

export function removeWorkspaceNoteDraft(app: App, board: TFile, key: string): void {
  const store = getStore(app, board);
  const draft = store.records.get(key);
  if (!draft) return;

  draft.releaseDraftGuard?.();
  store.records.delete(key);
  notify(store);
}

export function subscribeWorkspaceNoteDrafts(app: App, board: TFile, listener: () => void): () => void {
  const store = getStore(app, board);
  store.listeners.add(listener);
  return () => store.listeners.delete(listener);
}
