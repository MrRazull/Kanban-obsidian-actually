import classcat from 'classcat';
import { Notice, parseLinktext, resolveSubpath, TFile } from 'obsidian';
import type { App } from 'obsidian';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/compat';

import { getCardSource, removeCardSourceMetadata } from '../../helpers/cardSource';
import { createNoteFromCard } from '../../helpers/createNoteFromCard';
import { registerWorkspaceNoteContext, registerWorkspaceNoteDraftGuard, startLinkCardToNote } from '../../helpers/linkCardToNote';
import { splitLinkTarget } from '../../helpers/linkTargets';
import {
  getWorkspaceNoteFiles,
  readWorkspaceNote,
  saveWorkspaceNote,
  workspaceNoteText,
} from '../../helpers/workspaceNotes';
import type { WorkspaceNoteSnapshot } from '../../helpers/workspaceNotes';
import { collectCancelledSymbols, collectDoneSymbols, getCheckCharKind } from '../../helpers/taskStatus';
import { t } from '../../lang/helpers';
import { getTasksPluginSettings } from '../../parsers/helpers/inlineMetadata';
import { removeBlockId } from '../../parsers/helpers/parser';
import { BoardNoteDraftList, BoardNoteEditor } from './BoardNoteEditor';
import { DiscussionSummarySave } from './DiscussionSummarySave';
import { CardTaskContext } from './CardTaskContext';
import type { SummaryDestination } from './DiscussionSummarySave';
import { meetingTaskText, nextStepMarkdown } from './meetingActions';
import type { BoardNoteConflict, BoardNoteDraft, BoardNoteDraftSummary, BoardNoteFileChoice, BoardNoteStatus } from './BoardNoteEditor';
import {
  createWorkspaceNoteDraftKey,
  findWorkspaceNoteDraftByFile,
  getWorkspaceNoteDraft,
  getWorkspaceNoteDrafts,
  subscribeWorkspaceNoteDrafts,
  upsertWorkspaceNoteDraft,
} from './workspaceNoteDrafts';
import type { WorkspaceNoteDraftRecord } from './workspaceNoteDrafts';
import { flushWorkspaceNoteAutosave, scheduleWorkspaceNoteAutosave } from './workspaceNoteAutosave';
import { MarkdownRenderer } from '../MarkdownRenderer/MarkdownRenderer';
import { KanbanContext } from '../context';
import { Icon } from '../Icon/Icon';
import { DEFAULT_SUBTASK_DISPLAY, renderSubtaskMarkdown } from '../Item/subtasks';
import type { Item } from '../types';
import {
  buildMeetingSummary,
  formatWorkspaceDate,
  getCardDateFields,
  getCardRecurrence,
  getCardSubtasks,
  getCardTitleParts,
  getTaskStatusLabel,
} from './helpers';
import type { BoardAgendaItem, BoardWorkspaceItem, BoardWorkspaceProps, BoardWorkspaceSource } from './types';

interface SourceState {
  item: Item;
  loading: boolean;
  result?: BoardWorkspaceSource;
  failed?: boolean;
}

interface SourceRequest {
  boardPath: string;
  item: Item;
  token: number;
  promise: Promise<BoardWorkspaceSource | null>;
}

interface SourceStateSession {
  boardPath: string;
  entries: Map<string, SourceState>;
}

const text = (key: string) => t(key as never) || key;
const SOURCE_EXCERPT_MAX_LINES = 14;
const SOURCE_EXCERPT_MAX_CHARS = 900;

interface BoardCardIdentity {
  id: string;
  blockId: string;
  titleRaw: string;
  linklessTitle: string;
}

const knownBoardCards = new WeakMap<TFile, Map<string, BoardCardIdentity>>();

function cardIdentity(item: Item): string {
  const blockId = item.data.blockId?.trim();
  return blockId ? `block:${blockId}` : `title:${item.data.titleRaw}`;
}

function linklessTitle(titleRaw: string): string {
  return removeCardSourceMetadata(titleRaw)
    .replace(/!?(?:\[\[)([^\]]+)(?:\]\])/g, (_whole, target: string) => target.split('|')[1] || '')
    .replace(/\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)/g, '$1')
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trimEnd();
}

function cardIdentities(items: readonly BoardWorkspaceItem[]): Map<string, BoardCardIdentity> {
  return new Map(items.map(({ item }) => [item.id, {
    id: item.id,
    blockId: item.data.blockId?.trim() || '',
    titleRaw: item.data.titleRaw,
    linklessTitle: linklessTitle(item.data.titleRaw),
  }]));
}

function rebindDraftCards(app: App, board: TFile, items: readonly BoardWorkspaceItem[]): void {
  const currentCards = cardIdentities(items);
  const previousCards = knownBoardCards.get(board);
  knownBoardCards.set(board, currentCards);
  if (!previousCards) return;

  const current = Array.from(currentCards.values());
  const previous = Array.from(previousCards.values());
  for (const draft of getWorkspaceNoteDrafts(app, board)) {
    if (currentCards.has(draft.cardId)) {
      const card = currentCards.get(draft.cardId)!;
      const identity = card.blockId ? `block:${card.blockId}` : `title:${card.titleRaw}`;
      if (draft.cardIdentity !== identity || draft.cardTitleRaw !== card.titleRaw) {
        upsertWorkspaceNoteDraft(app, board, {
          ...draft,
          cardIdentity: identity,
          cardTitleRaw: card.titleRaw,
        });
      }
      continue;
    }

    const oldCard = previousCards.get(draft.cardId);
    let match: BoardCardIdentity | undefined;
    if (oldCard?.blockId) {
      const matches = current.filter((card) => card.blockId === oldCard.blockId);
      if (matches.length === 1) match = matches[0];
    } else if (oldCard) {
      const exactMatches = current.filter((card) => card.titleRaw === oldCard.titleRaw);
      if (exactMatches.length === 1) {
        match = exactMatches[0];
      } else {
        const priorSameSignature = previous.filter((card) => card.linklessTitle === oldCard.linklessTitle);
        const currentSameSignature = current.filter((card) => card.linklessTitle === oldCard.linklessTitle);
        if (
          priorSameSignature.length === 1 &&
          currentSameSignature.length === 1 &&
          currentSameSignature[0].titleRaw !== oldCard.titleRaw &&
          getWorkspaceNoteFiles(app, board, currentSameSignature[0].titleRaw).includes(draft.file)
        ) match = currentSameSignature[0];
      }
    }

    if (!match) {
      if (draft.releaseDraftGuard) {
        draft.releaseDraftGuard();
        upsertWorkspaceNoteDraft(app, board, { ...draft, editing: false, releaseDraftGuard: undefined });
      }
      continue;
    }
    upsertWorkspaceNoteDraft(app, board, {
      ...draft,
      cardId: match.id,
      cardIdentity: match.blockId ? `block:${match.blockId}` : `title:${match.titleRaw}`,
      cardTitleRaw: match.titleRaw,
    });
  }
}

function isLiveNoteFile(app: App, file: TFile): boolean {
  return file.extension.toLowerCase() === 'md' && app.vault.getAbstractFileByPath(file.path) === file;
}

function unavailableDraft(app: App, draft: WorkspaceNoteDraftRecord): WorkspaceNoteDraftRecord {
  draft.releaseDraftGuard?.();
  const atOldPath = app.vault.getAbstractFileByPath(draft.notePath);
  return {
    ...draft,
    latestSnapshot: undefined,
    latestMissing: true,
    conflictReason: atOldPath && atOldPath !== draft.file ? 'replaced' : 'deleted',
    status: 'orphaned',
    editing: false,
    loading: false,
    saving: false,
    releaseDraftGuard: undefined,
    statusMessage: text('The note is unavailable. Your draft is still here.'),
  };
}

function reconcileDraftFiles(app: App, board: TFile): void {
  for (const draft of getWorkspaceNoteDrafts(app, board)) {
    if (!isLiveNoteFile(app, draft.file)) {
      if (!draft.latestMissing) upsertWorkspaceNoteDraft(app, board, unavailableDraft(app, draft));
      continue;
    }
    const path = draft.file.path;
    if (draft.notePath === path || draft.latestMissing) continue;
    upsertWorkspaceNoteDraft(app, board, {
      ...draft,
      notePath: path,
      // Retain the exact base bytes so the next save still detects outside edits.
      snapshot: draft.snapshot && { ...draft.snapshot, path },
      latestSnapshot: undefined,
      conflictReason: draft.status === 'conflict' ? 'renamed' : draft.conflictReason,
    });
  }
}

function normalizeHeading(value: string): string {
  return value.trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLocaleLowerCase();
}

function extractSourceExcerpt(markdown: string, target: NonNullable<ReturnType<typeof splitLinkTarget>>): string {
  const lines = markdown.split(/\r?\n/);
  let contentStart = 0;
  if (lines[0]?.trim() === '---') {
    const frontmatterEnd = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line.trim()));
    if (frontmatterEnd >= 0) contentStart = frontmatterEnd + 1;
  }

  let start = -1;
  let end = -1;
  if (target.blockId) {
    start = lines.findIndex((line) => line.includes(`^${target.blockId}`));
    if (start >= 0) {
      while (start > contentStart && lines[start - 1].trim() && !/^\s{0,3}#{1,6}\s/.test(lines[start - 1])) start--;
      end = lines.findIndex((line, index) => index > start && (!line.trim() || /^\s{0,3}#{1,6}\s/.test(line)));
    }
  }

  if (start < 0 && target.heading) {
    const heading = normalizeHeading(target.heading.replace(/^#+\s*/, ''));
    start = lines.findIndex((line) => {
      const match = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      return !!match && normalizeHeading(match[2]) === heading;
    });
    if (start >= 0) {
      const level = /^\s{0,3}(#{1,6})/.exec(lines[start])?.[1].length || 1;
      end = lines.findIndex((line, index) => {
        if (index <= start) return false;
        const match = /^\s{0,3}(#{1,6})\s/.exec(line);
        return !!match && match[1].length <= level;
      });
    }
  }

  if (start < 0) {
    start = contentStart;
    end = Math.min(lines.length, start + SOURCE_EXCERPT_MAX_LINES);
  } else if (end < 0) {
    end = Math.min(lines.length, start + SOURCE_EXCERPT_MAX_LINES);
  }

  const excerptStart = start;
  const excerptEnd = Math.min(end < 0 ? lines.length : end, excerptStart + SOURCE_EXCERPT_MAX_LINES);
  let excerpt = lines.slice(excerptStart, excerptEnd).join('\n');
  if (excerpt.length > SOURCE_EXCERPT_MAX_CHARS) {
    excerpt = `${excerpt.slice(0, SOURCE_EXCERPT_MAX_CHARS - 1).trimEnd()}…`;
  }
  if (excerptStart > contentStart) excerpt = `…\n${excerpt}`;
  if (excerptEnd < lines.length) excerpt = `${excerpt}\n…`;
  return excerpt.trim();
}

function titleLine(item: Item): string {
  const title = removeBlockId(getCardTitleParts(item.data.title).title).trim();
  return title || removeBlockId(item.data.titleRaw.split(/\r?\n/, 1)[0]).trim();
}

function itemTextParts(item: Item): { title: string; description: string } {
  const parts = getCardTitleParts(item.data.title);
  return {
    title: titleLine(item),
    description: renderSubtaskMarkdown(parts.description, DEFAULT_SUBTASK_DISPLAY).trim(),
  };
}

function withCount(template: string, values: Record<string, number>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replace(`{${key}}`, String(value)),
    template
  );
}

function describeStatus(status: BoardAgendaItem['status']): string {
  if (status === 'discussed') return text('Discussed');
  if (status === 'deferred') return deferredStatusLabel();
  return text('Pending');
}

function deferredStatusLabel(): string {
  return text('Deferred {count}').replace('{count}', '').trim();
}

function describeTaskStatus(status: 'open' | 'done' | 'cancelled'): string {
  if (status === 'done') return text('Done');
  if (status === 'cancelled') return text('Cancelled');
  return text('Open');
}

function sourceLabels(): {
  title: string;
  sourceUnavailable: string;
  pending: string;
  discussed: string;
  deferred: string;
  decision: string;
  nextStep: string;
} {
  return {
    title: text('Meeting summary'),
    sourceUnavailable: text('Source unavailable'),
    pending: text('Pending'),
    discussed: text('Discussed'),
    deferred: deferredStatusLabel(),
    decision: text('Decision'),
    nextStep: text('Next step'),
  };
}

export function BoardWorkspace({
  workspace,
  items,
  getSource,
  onReturnToCard,
  onSelectCardsOnBoard,
  capturedContext,
  onEndCapturedContext,
  onCreateAnother,
}: BoardWorkspaceProps) {
  const { stateManager, view } = useContext(KanbanContext);
  const [sourceStateSession, setSourceStateSession] = useState<SourceStateSession>(() => ({
    boardPath: workspace.boardPath,
    entries: new Map(),
  }));
  const sourceBoardPathRef = useRef(workspace.boardPath);
  const sourceRequests = useRef(new Map<string, SourceRequest>());
  const sourceRequestSequence = useRef(0);
  const summaryLoadRequestRef = useRef(0);
  const [summaryLoadedContextKey, setSummaryLoadedContextKey] = useState('');
  sourceBoardPathRef.current = workspace.boardPath;
  const boardFile = stateManager.file;
  const noteDraftBoardRef = useRef(boardFile);
  const paneRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const summaryTextRef = useRef<HTMLTextAreaElement>(null);
  const summaryMarkdownDetailsRef = useRef<HTMLDetailsElement>(null);
  const summarySection = useRef<HTMLElement>(null);
  const summaryDestination = useMemo<SummaryDestination>(() => ({}), [boardFile, workspace.isOpen]);
  const summaryReturn = useRef<{ board: TFile; itemId: string; top: number } | null>(null);
  const [summarySelectionMessage, setSummarySelectionMessage] = useState('');
  const [workspaceNoteDraftRevision, setWorkspaceNoteDraftRevision] = useState(0);
  const [workspaceNoteSelections, setWorkspaceNoteSelections] = useState<Record<string, TFile | undefined>>({});
  const [workspaceNoteFilesByCard, setWorkspaceNoteFilesByCard] = useState<Record<string, BoardNoteFileChoice>>({});
  const [workspaceNoteStatuses, setWorkspaceNoteStatuses] = useState<Record<string, BoardNoteStatus>>({});
  const autoOpenedWorkspaceNoteRef = useRef('');
  const [workspaceNotePreview, setWorkspaceNotePreview] = useState<{
    file: TFile; path: string; text?: string; loading: boolean;
  } | null>(null);

  const itemsById = useMemo(() => new Map(items.map((entry) => [entry.item.id, entry])), [items]);
  const itemsByIdRef = useRef(itemsById);
  itemsByIdRef.current = itemsById;
  const summaryItemIdsRef = useRef({ items: new WeakMap<Item, number>(), nextId: 0 });
  const summaryAgendaItemIds = workspace.agenda.map((entry) => entry.itemId);
  const summaryContextKey = JSON.stringify([
    workspace.boardPath,
    summaryAgendaItemIds.map((itemId) => {
      const item = itemsById.get(itemId)?.item;
      if (!item) return [itemId, null];
      let identity = summaryItemIdsRef.current.items.get(item);
      if (identity === undefined) {
        identity = ++summaryItemIdsRef.current.nextId;
        summaryItemIdsRef.current.items.set(item, identity);
      }
      return [itemId, identity];
    }),
  ]);
  const summaryLinksPending = workspace.isOpen && workspace.view === 'summary' &&
    summaryLoadedContextKey !== summaryContextKey;
  const workspaceNoteDraftRecords = useMemo(
    () => getWorkspaceNoteDrafts(view.app, boardFile),
    [view.app, boardFile, workspaceNoteDraftRevision]
  );
  const sourceStates = sourceStateSession.boardPath === workspace.boardPath
    ? sourceStateSession.entries
    : new Map<string, SourceState>();
  const setSourceStates = useCallback((update: (current: Map<string, SourceState>) => Map<string, SourceState>) => {
    setSourceStateSession((current) => {
      const boardPath = sourceBoardPathRef.current;
      const entries = current.boardPath === boardPath ? current.entries : new Map<string, SourceState>();
      const nextEntries = update(entries);
      return current.boardPath === boardPath && nextEntries === entries
        ? current
        : { boardPath, entries: nextEntries };
    });
  }, []);
  const activeEntry = workspace.activeItemId ? itemsById.get(workspace.activeItemId) : undefined;
  const activeItem = activeEntry?.item;
  const activeItemIdRef = useRef(activeItem?.id);
  activeItemIdRef.current = activeItem?.id;
  const activeTitle = activeItem ? itemTextParts(activeItem) : null;
  const activeCapturedContext = capturedContext?.itemId === activeItem?.id ? capturedContext : undefined;
  const noteSourceLink = activeItem ? getCardSource(activeItem.data.titleRaw) : undefined;
  const dateTrigger = stateManager.getSetting('date-trigger') as string | undefined;
  const workspaceNoteFiles = activeItem && workspace.isOpen && workspace.view === 'details'
    ? (() => {
      const candidates = getWorkspaceNoteFiles(view.app, boardFile, activeItem.data.titleRaw, dateTrigger);
      const remembered = workspaceNoteDraftRecords
        .filter((draft) => draft.cardId === activeItem.id && draft.editing && !draft.latestMissing)
        .map((draft) => draft.file);
      const unlinked = workspaceNoteFilesByCard[activeItem.id]?.file;
      const files = new Set([...candidates, ...remembered, ...(unlinked ? [unlinked] : [])]);
      return Array.from(files).filter((file) => isLiveNoteFile(view.app, file)).map((file) => ({ path: file.path, file }));
    })()
    : [];
  const storedWorkspaceNoteFile = activeItem ? workspaceNoteSelections[activeItem.id] : undefined;
  const selectedWorkspaceNote = workspaceNoteFiles.find((choice) => choice.file === storedWorkspaceNoteFile) ||
    (workspaceNoteFiles.length === 1 ? workspaceNoteFiles[0] : undefined);
  const activeWorkspaceNoteDraftRecord = selectedWorkspaceNote
    ? findWorkspaceNoteDraftByFile(view.app, boardFile, selectedWorkspaceNote.file)
    : undefined;
  const activeWorkspaceNoteDraft: BoardNoteDraft | undefined = activeWorkspaceNoteDraftRecord
    ? {
      snapshot: activeWorkspaceNoteDraftRecord.snapshot,
      textBeforeReconcile: activeWorkspaceNoteDraftRecord.textBeforeReconcile,
      text: activeWorkspaceNoteDraftRecord.text,
      editing: activeWorkspaceNoteDraftRecord.editing,
      loading: activeWorkspaceNoteDraftRecord.loading,
      saving: activeWorkspaceNoteDraftRecord.saving,
      status: activeWorkspaceNoteDraftRecord.status,
      statusMessage: activeWorkspaceNoteDraftRecord.statusMessage,
    }
    : undefined;
  const activeAutosaveKey = activeWorkspaceNoteDraftRecord?.editing
    ? activeWorkspaceNoteDraftRecord.key : undefined;
  useEffect(() => {
    if (!activeAutosaveKey) return;
    return () => { void flushWorkspaceNoteAutosave(activeAutosaveKey).catch(console.error); };
  }, [activeAutosaveKey]);

  const activeWorkspaceNoteConflict: BoardNoteConflict | undefined = activeWorkspaceNoteDraftRecord?.status === 'conflict' ||
    activeWorkspaceNoteDraftRecord?.status === 'orphaned'
    ? {
      key: activeWorkspaceNoteDraftRecord.key,
      reason: activeWorkspaceNoteDraftRecord.conflictReason || (activeWorkspaceNoteDraftRecord.latestMissing ? 'deleted' : 'changed'),
      localText: activeWorkspaceNoteDraftRecord.text,
      localPath: activeWorkspaceNoteDraftRecord.snapshot?.path || activeWorkspaceNoteDraftRecord.notePath,
      latestPath: activeWorkspaceNoteDraftRecord.latestSnapshot?.path,
      latestSnapshot: activeWorkspaceNoteDraftRecord.latestSnapshot,
      latestText: activeWorkspaceNoteDraftRecord.latestSnapshot
        ? workspaceNoteText(activeWorkspaceNoteDraftRecord.latestSnapshot.markdown)
        : undefined,
      latestMissing: activeWorkspaceNoteDraftRecord.latestMissing,
    }
    : undefined;
  const workspaceNoteDraftSummaries: BoardNoteDraftSummary[] = [];
  for (const draft of workspaceNoteDraftRecords) {
    const dirty = !!draft.snapshot && workspaceNoteText(draft.snapshot.markdown) !== draft.text;
    if (!dirty && draft.status !== 'conflict') continue;
    const orphaned = draft.status === 'orphaned' || !isLiveNoteFile(view.app, draft.file) ||
      (!itemsById.has(draft.cardId) && items.filter((entry) => cardIdentity(entry.item) === draft.cardIdentity).length !== 1);
    const state = orphaned ? 'orphaned' : draft.status === 'conflict' ? 'conflict'
      : draft.status === 'error' ? 'error' : 'editing';
    if (draft.key === activeAutosaveKey && state === 'editing' &&
        draft.textBeforeReconcile === undefined) continue;
    workspaceNoteDraftSummaries.push({
      key: draft.key,
      cardId: draft.cardId,
      notePath: draft.notePath,
      title: draft.file.basename || draft.notePath,
      updatedAt: draft.updatedAt,
      state,
    });
  }
  const activeWorkspaceNoteStatus = activeItem ? workspaceNoteStatuses[activeItem.id] : undefined;
  const topicId = workspace.topicItemId || workspace.agenda[0]?.itemId || null;
  const topic = topicId ? workspace.agenda.find((entry) => entry.itemId === topicId) : undefined;
  const topicEntry = topic ? itemsById.get(topic.itemId) : undefined;
  const topicItem = topicEntry?.item;
  const topicTitle = topicItem ? itemTextParts(topicItem) : null;
  const activeSourceCandidate = workspace.activeItemId ? sourceStates.get(workspace.activeItemId) : undefined;
  const activeSource = activeSourceCandidate?.item === activeItem ? activeSourceCandidate : undefined;
  const topicTaskStatusSettings = getTasksPluginSettings(view.app)?.statusSettings;
  const doneSymbols = collectDoneSymbols(topicTaskStatusSettings);
  const cancelledSymbols = collectCancelledSymbols(topicTaskStatusSettings);
  const dateFormat = stateManager.getSetting('date-format') as string;
  const dateDisplayFormat = stateManager.getSetting('date-display-format') as string;
  const workspaceTitle = workspace.view === 'details'
    ? text('Board and details')
    : workspace.view === 'discussion'
      ? text('Discussion')
      : text('Meeting summary');
  const headingId = view.id + '-workspace-heading';
  const cardTitleId = view.id + '-workspace-card-title';

  useEffect(() => {
    const app = view.app;
    const unsubscribe = subscribeWorkspaceNoteDrafts(app, boardFile, () => {
      setWorkspaceNoteDraftRevision((revision) => revision + 1);
    });
    const reconcile = () => reconcileDraftFiles(app, boardFile);
    reconcile();
    const renameRef = app.vault.on('rename', reconcile);
    const deleteRef = app.vault.on('delete', reconcile);
    return () => {
      unsubscribe();
      app.vault.offref(renameRef);
      app.vault.offref(deleteRef);
    };
  }, [boardFile, view.app]);

  useEffect(() => {
    rebindDraftCards(view.app, boardFile, items);
  }, [boardFile, items, view.app]);
  // A new block ID may have been written from the meeting panel while previewing the note.
  useEffect(() => {
    const file = workspaceNotePreview?.file;
    if (!file || file !== selectedWorkspaceNote?.file) return;
    const { vault } = view.app;
    let revision = 0;
    const ref = vault.on('modify', (changed) => {
      if (changed !== file) return;
      const request = ++revision;
      void readWorkspaceNote(view.app, file).then((snapshot) => {
        if (request !== revision) return;
        setWorkspaceNotePreview((current) => current?.file === file && current.path === snapshot.path
          ? { ...current, loading: false, text: workspaceNoteText(snapshot.markdown) } : current);
      }).catch(() => undefined);
    });
    return () => { revision++; vault.offref(ref); };
  }, [workspaceNotePreview?.file, selectedWorkspaceNote?.file, view.app]);
  useEffect(() => {
    for (const [key, request] of sourceRequests.current) {
      if (request.boardPath !== workspace.boardPath) sourceRequests.current.delete(key);
    }
    setSourceStateSession((current) => current.boardPath === workspace.boardPath
      ? current
      : { boardPath: workspace.boardPath, entries: new Map() });
    if (noteDraftBoardRef.current !== boardFile) {
      noteDraftBoardRef.current = boardFile;
      setWorkspaceNoteSelections({});
      setWorkspaceNoteFilesByCard({});
      setWorkspaceNoteStatuses({});
      setWorkspaceNotePreview(null);
    }
  }, [boardFile, workspace.boardPath]);

  useEffect(() => {
    for (const [key, request] of sourceRequests.current) {
      if (request.boardPath === workspace.boardPath && itemsById.get(request.item.id)?.item !== request.item) {
        sourceRequests.current.delete(key);
      }
    }

    setSourceStates((current) => {
      let next: Map<string, SourceState> | null = null;
      for (const [itemId, sourceState] of current) {
        if (itemsById.get(itemId)?.item === sourceState.item) continue;
        if (!next) next = new Map(current);
        next.delete(itemId);
      }
      return next || current;
    });
  }, [itemsById, setSourceStates, workspace.boardPath]);

  useEffect(() => {
    workspace.agenda.forEach((entry) => {
      const current = itemsById.get(entry.itemId);
      if (!current) return;
      workspace.updateAgendaSnapshot(entry.itemId, titleLine(current.item), current.laneTitle);
    });
  }, [itemsById, workspace.agenda, workspace.updateAgendaSnapshot]);

  const loadSource = useCallback((itemId: string): Promise<BoardWorkspaceSource | null> => {
    const boardPath = workspace.boardPath;
    if (sourceBoardPathRef.current !== boardPath) return Promise.resolve(null);
    const item = itemsById.get(itemId)?.item;
    if (!item) return Promise.resolve(null);

    const cached = sourceStates.get(itemId);
    if (cached?.item === item && cached.result?.rawMarkdown != null) {
      return Promise.resolve(cached.result);
    }
    const requestKey = JSON.stringify([boardPath, itemId]);
    const existingRequest = sourceRequests.current.get(requestKey);
    if (existingRequest?.item === item) return existingRequest.promise;

    const token = ++sourceRequestSequence.current;

    setSourceStates((current) => {
      const next = new Map(current);
      next.set(itemId, { item, loading: true });
      return next;
    });

    const isCurrentRequest = () =>
      sourceBoardPathRef.current === boardPath &&
      sourceRequests.current.get(requestKey)?.token === token &&
      itemsByIdRef.current.get(itemId)?.item === item;

    const request = Promise.resolve()
      .then(() => getSource(item))
      .then((result) => {
        if (!isCurrentRequest()) return null;
        setSourceStates((current) => {
          const next = new Map(current);
          next.set(itemId, { item, loading: false, result });
          return next;
        });
        return result;
      })
      .catch(() => {
        if (!isCurrentRequest()) return null;
        setSourceStates((current) => {
          const next = new Map(current);
          next.set(itemId, { item, loading: false, failed: true });
          return next;
        });
        return null;
      })
      .finally(() => {
        if (sourceRequests.current.get(requestKey)?.token === token) {
          sourceRequests.current.delete(requestKey);
        }
      });

    sourceRequests.current.set(requestKey, { boardPath, item, token, promise: request });
    return request;
  }, [getSource, itemsById, setSourceStates, sourceStates, workspace.boardPath]);

  const loadSourceRef = useRef(loadSource);
  loadSourceRef.current = loadSource;
  useEffect(() => {
    if (!workspace.isOpen || workspace.view !== 'summary') {
      setSummaryLoadedContextKey('');
      return undefined;
    }

    const requestId = ++summaryLoadRequestRef.current;
    const contextKey = summaryContextKey;
    const sourceReads = summaryAgendaItemIds.map((itemId) =>
      Promise.resolve()
        .then(() => loadSourceRef.current(itemId))
        .then(() => undefined, () => undefined)
    );
    void Promise.all(sourceReads).then(() => {
      if (summaryLoadRequestRef.current === requestId) setSummaryLoadedContextKey(contextKey);
    });

    return () => { summaryLoadRequestRef.current += 1; };
  }, [summaryContextKey, workspace.isOpen, workspace.view]);

  const wasOpenRef = useRef(false);
  const lastActiveItemRef = useRef<string | null>(null);
  const lastViewRef = useRef(workspace.view);
  useEffect(() => {
    const opened = workspace.isOpen && !wasOpenRef.current;
    const selectedAnotherItem = workspace.isOpen && workspace.activeItemId !== lastActiveItemRef.current;
    const switchedView = workspace.isOpen && workspace.view !== lastViewRef.current;
    wasOpenRef.current = workspace.isOpen;
    lastActiveItemRef.current = workspace.activeItemId;
    lastViewRef.current = workspace.view;

    const pane = paneRef.current;
    if (!workspace.isOpen || workspace.view === 'details' || summaryReturn.current?.board !== boardFile) {
      summaryReturn.current = null;
    }
    if (!pane || (!opened && !switchedView && (!selectedAnotherItem || pane.contains(pane.ownerDocument.activeElement)))) return;
    const win = pane.ownerDocument.defaultView;
    const frame = win?.requestAnimationFrame(() => {
      const resume = summaryReturn.current;
      if (resume && workspace.view === 'discussion') {
        const fields = Array.from(pane.querySelectorAll<HTMLTextAreaElement>('textarea[data-agenda-field]'));
        const target = fields.find((field) => !field.value.trim()) ?? fields[0] ??
          pane.querySelector<HTMLElement>('[data-agenda-topic-id]');
        if (target) {
          target.focus();
          target.scrollIntoView?.({ block: 'nearest' });
          return;
        }
      }
      if (resume && workspace.view === 'summary' && summarySection.current) {
        const section = summarySection.current;
        summaryReturn.current = null;
        const buttons = section.querySelectorAll<HTMLButtonElement>('[data-workspace-action="edit-topic"]');
        const button = Array.from(buttons).find((candidate) => candidate.dataset.cardId === resume.itemId);
        if (button) {
          section.scrollTop = resume.top;
          button.focus({ preventScroll: true });
          button.scrollIntoView?.({ block: 'nearest' });
          return;
        }
      }
      const activeTab = pane.querySelector<HTMLButtonElement>('.kanban-plugin__workspace-tabs [aria-pressed="true"]');
      (activeTab ?? headingRef.current)?.focus({ preventScroll: true });
    });
    return () => { if (frame !== undefined) win?.cancelAnimationFrame(frame); };
  }, [boardFile, workspace.activeItemId, workspace.isOpen, workspace.view]);

  useLayoutEffect(() => {
    if (!activeItem) return undefined;
    const cardId = activeItem.id;
    const context = workspace.isOpen && workspace.view === 'details' && selectedWorkspaceNote
      ? {
        file: selectedWorkspaceNote.file,
        path: selectedWorkspaceNote.path,
        isEditing: !!activeWorkspaceNoteDraftRecord?.editing,
      }
      : null;
    registerWorkspaceNoteContext(stateManager, view.leaf, cardId, context);
    return () => registerWorkspaceNoteContext(stateManager, view.leaf, cardId, null);
  }, [
    activeItem?.id,
    activeWorkspaceNoteDraftRecord?.editing,
    selectedWorkspaceNote?.file,
    selectedWorkspaceNote?.path,
    stateManager,
    view.leaf,
    workspace.isOpen,
    workspace.view,
  ]);

  if ((!workspace.enabled && !workspace.detailsOnly) || !workspace.isOpen) return null;

  const returnToCard = (itemId: string | null, restoreOrigin = false) => {
    if (!itemId || !itemsById.has(itemId)) return;
    workspace.close(restoreOrigin);
    onReturnToCard(itemId);
  };

  const returnToBoard = () => {
    if (activeCapturedContext || workspace.detailsOnly) {
      const itemId = activeCapturedContext?.itemId || workspace.activeItemId;
      onEndCapturedContext?.();
      if (itemId && itemsById.has(itemId)) {
        returnToCard(itemId);
      } else {
        workspace.close(true);
      }
      return;
    }
    workspace.close(true);
  };

  const returnToNote = async () => {
    if (!activeCapturedContext?.returnToNote) return;
    const callback = activeCapturedContext.returnToNote;
    onEndCapturedContext?.();
    try {
      await callback();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : text('Source unavailable'));
    }
  };

  const createAnother = async () => {
    if (!activeItem || !onCreateAnother) return;
    try {
      await onCreateAnother(activeItem.id);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : text('Source unavailable'));
    }
  };

  const createAnotherFromSource = async () => {
    if (activeCapturedContext?.createAnother) {
      try {
        await activeCapturedContext.createAnother();
      } catch (error) {
        new Notice(error instanceof Error ? error.message : text('Source unavailable'));
      }
      return;
    }
    await createAnother();
  };

  const addCurrentToAgenda = () => {
    if (!activeItem || !activeEntry) return;
    const itemId = activeItem.id;
    workspace.addToAgenda(itemId, titleLine(activeItem), activeEntry.laneTitle);
    void loadSource(itemId);
  };

  const app = view.app;
  const draftForFile = (file: TFile) => findWorkspaceNoteDraftByFile(app, boardFile, file);
  const fileForPath = (path: string) => workspaceNoteFiles.find((choice) => choice.path === path)?.file;
  const draftForPath = (path: string) => {
    const file = fileForPath(path);
    return file && file.path === path && isLiveNoteFile(app, file) ? draftForFile(file) : undefined;
  };
  const getDraft = (key: string) => getWorkspaceNoteDraft(app, boardFile, key);
  const putDraft = (draft: WorkspaceNoteDraftRecord) => upsertWorkspaceNoteDraft(app, boardFile, draft);

  const draftHasChanges = (draft: WorkspaceNoteDraftRecord) =>
    !!draft.snapshot && workspaceNoteText(draft.snapshot.markdown) !== draft.text;

  const guardDraft = (draft: WorkspaceNoteDraftRecord): WorkspaceNoteDraftRecord => {
    if (draft.releaseDraftGuard || !draftHasChanges(draft)) return draft;
    return { ...draft, releaseDraftGuard: registerWorkspaceNoteDraftGuard(app, boardFile, draft.file) };
  };

  const editWorkspaceNote = async (
    item: Item,
    path: string,
    file: TFile
  ): Promise<WorkspaceNoteDraftRecord | undefined> => {
    if (file.path !== path || !isLiveNoteFile(app, file)) return undefined;

    let current = draftForFile(file);
    if (current?.loading) return undefined;
    if (current?.status === 'orphaned') return undefined;
    if (current?.snapshot) {
      const owner = itemsByIdRef.current.get(current.cardId)?.item || item;
      const reopen = (draft: WorkspaceNoteDraftRecord) => guardDraft({
        ...draft,
        cardId: owner.id,
        cardIdentity: cardIdentity(owner),
        cardTitleRaw: owner.data.titleRaw,
        editing: true,
        updatedAt: Date.now(),
      });
      if (current.status === 'conflict' || current.saving || draftHasChanges(current) ||
          current.textBeforeReconcile !== undefined) {
        const next = reopen(current);
        putDraft(next);
        return next;
      }

      // Only a clean, idle draft needs a fresh read when the user returns to its card.
      await flushWorkspaceNoteAutosave(current.key);
      const stable = getDraft(current.key);
      if (!stable) return undefined;
      if (stable.status === 'orphaned') return stable;
      if (stable.status === 'conflict' || stable.saving ||
          draftHasChanges(stable) || stable.textBeforeReconcile !== undefined) {
        const next = reopen(stable);
        putDraft(next);
        return next;
      }
      current = stable;
    }

    const pending = guardDraft({
      ...current,
      key: current?.key ?? createWorkspaceNoteDraftKey(),
      cardId: item.id,
      cardIdentity: cardIdentity(item),
      cardTitleRaw: item.data.titleRaw,
      notePath: path,
      file,
      text: current?.snapshot ? current.text : '',
      editing: true,
      loading: true,
      saving: false,
      status: undefined,
      statusMessage: text('Loading note…'),
      updatedAt: Date.now(),
    });
    putDraft(pending);

    try {
      const snapshot = await readWorkspaceNote(app, file);
      const latest = getDraft(pending.key);
      if (!latest?.loading) return undefined;
      if (!isLiveNoteFile(app, latest.file)) {
        const unavailable = unavailableDraft(app, latest);
        putDraft(unavailable);
        return unavailable;
      }
      const next = guardDraft({
        ...latest,
        notePath: snapshot.path,
        snapshot,
        text: workspaceNoteText(snapshot.markdown),
        loading: false,
        statusMessage: undefined,
        updatedAt: Date.now(),
      });
      putDraft(next);
      return next;
    } catch {
      const latest = getDraft(pending.key);
      if (!latest?.loading) return undefined;
      if (!isLiveNoteFile(app, latest.file)) {
        const unavailable = unavailableDraft(app, latest);
        putDraft(unavailable);
        return unavailable;
      }
      latest.releaseDraftGuard?.();
      putDraft({
        ...latest,
        editing: false,
        loading: false,
        status: 'error',
        statusMessage: text('Could not load the note.'),
        releaseDraftGuard: undefined,
      });
      return undefined;
    }
  };

  const autoOpenKey = workspace.isOpen && workspace.view === 'details' && activeItem && selectedWorkspaceNote
    ? `${boardFile.path}\u0000${activeItem.id}\u0000${selectedWorkspaceNote.path}`
    : '';
  useEffect(() => {
    if (!autoOpenKey) {
      autoOpenedWorkspaceNoteRef.current = '';
      return;
    }
    if (autoOpenedWorkspaceNoteRef.current === autoOpenKey || !activeItem || !selectedWorkspaceNote) return;
    autoOpenedWorkspaceNoteRef.current = autoOpenKey;
    void editWorkspaceNote(activeItem, selectedWorkspaceNote.path, selectedWorkspaceNote.file);
  }, [autoOpenKey, activeItem, selectedWorkspaceNote, editWorkspaceNote]);

  const recordWorkspaceNoteSave = (draft: WorkspaceNoteDraftRecord, snapshot: WorkspaceNoteSnapshot) => {
    const clean = workspaceNoteText(snapshot.markdown) === draft.text;
    if (clean) draft.releaseDraftGuard?.();
    const retainBuffer = draft.editing || !clean;
    putDraft({
      ...draft,
      notePath: snapshot.path,
      snapshot: retainBuffer ? snapshot : undefined,
      text: retainBuffer ? draft.text : '',
      latestSnapshot: undefined,
      textBeforeReconcile: undefined,
      saving: false,
      status: clean ? 'saved' : 'editing',
      statusMessage: undefined,
      conflictReason: undefined,
      releaseDraftGuard: clean ? undefined : draft.releaseDraftGuard,
      updatedAt: Date.now(),
    });
  };

  const saveWorkspaceNoteDraft = async (key: string) => {
    const draft = getDraft(key);
    if (!draft?.snapshot || draft.loading || draft.saving ||
        draft.status === 'conflict' || draft.status === 'orphaned' || draft.status === 'error') return;
    if (!draftHasChanges(draft)) {
      recordWorkspaceNoteSave(draft, draft.snapshot);
      return;
    }
    if (draft.textBeforeReconcile !== undefined) return;

    putDraft({ ...draft, saving: true, statusMessage: undefined, updatedAt: Date.now() });
    try {
      const saved = await saveWorkspaceNote(app, draft.snapshot, draft.text);
      const current = getDraft(key);
      if (current?.saving) recordWorkspaceNoteSave(current, saved);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const latestSnapshot = await readWorkspaceNote(app, draft.file).catch(() => undefined);
      const current = getDraft(key);
      if (!current?.saving) return;
      if (!isLiveNoteFile(app, draft.file) || (code === 'unavailable' && !latestSnapshot)) {
        putDraft(unavailableDraft(app, current));
        return;
      }

      const renamed = !!latestSnapshot && latestSnapshot.path !== draft.snapshot.path;
      const changed = !!latestSnapshot && latestSnapshot.markdown !== draft.snapshot.markdown;
      const conflict = code === 'native-editor' || code === 'conflict' || renamed || changed;
      putDraft({
        ...current,
        latestSnapshot,
        conflictReason: code === 'native-editor' ? 'native-editor' : renamed ? 'renamed' : 'changed',
        saving: false,
        status: conflict ? 'conflict' : 'error',
        statusMessage: text(conflict
          ? 'The note changed elsewhere. Your draft is still here.'
          : 'Could not save the note. Your draft is still here.'),
        updatedAt: Date.now(),
      });
    }
  };

  const queueWorkspaceNoteSave = (key: string) => {
    scheduleWorkspaceNoteAutosave(key, () => saveWorkspaceNoteDraft(key));
  };

  const updateWorkspaceNoteText = (path: string, value: string) => {
    const current = draftForPath(path);
    if (!current?.editing || current.loading || current.status === 'orphaned' || current.text === value) return;
    const conflict = current.status === 'conflict';
    const next = guardDraft({
      ...current,
      text: value,
      status: conflict ? 'conflict' : 'editing',
      statusMessage: conflict ? current.statusMessage : undefined,
      updatedAt: Date.now(),
    });
    putDraft(next);
    if (!conflict) queueWorkspaceNoteSave(next.key);
  };

  const confirmWorkspaceNoteWrite = (path: string) => {
    const draft = draftForPath(path);
    if (!draft?.editing || draft.loading || draft.saving || draft.status === 'conflict') return;
    putDraft({
      ...draft, status: 'editing', statusMessage: undefined,
      textBeforeReconcile: undefined,
    });
    queueWorkspaceNoteSave(draft.key);
    void flushWorkspaceNoteAutosave(draft.key).catch(console.error);
  };

  const closeWorkspaceNoteEditor = (path: string) => {
    const draft = draftForPath(path);
    if (!draft?.snapshot || !draft.editing || draft.loading) return;
    const closed = { ...draft, editing: false };
    if (!draft.saving && !draftHasChanges(draft) && draft.status !== 'conflict' && draft.status !== 'error') {
      recordWorkspaceNoteSave(closed, draft.snapshot);
      return;
    }
    putDraft(closed);
    queueWorkspaceNoteSave(draft.key);
    void flushWorkspaceNoteAutosave(draft.key).catch(console.error);
  };

  const refreshLatestForDraft = async (key: string) => {
    const draft = getDraft(key);
    if (draft?.status !== 'conflict' || draft.saving) return;
    try {
      const latestSnapshot = await readWorkspaceNote(app, draft.file);
      const current = getDraft(key);
      if (current?.status !== 'conflict' || current.latestSnapshot !== draft.latestSnapshot) return;
      if (latestSnapshot.path === current.latestSnapshot?.path &&
          latestSnapshot.markdown === current.latestSnapshot.markdown) return;
      putDraft({ ...current, latestSnapshot });
    } catch {
      const current = getDraft(key);
      if (current?.status !== 'conflict') return;
      if (isLiveNoteFile(app, current.file)) new Notice(text('Could not load the note.'));
      else putDraft(unavailableDraft(app, current));
    }
  };

  const copyWorkspaceNoteDraft = async (key: string) => {
    const draft = getDraft(key);
    if (!draft) return;
    try {
      const clipboard = view.containerEl.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard?.writeText) throw new Error('Clipboard is unavailable');
      await clipboard.writeText(draft.text);
      new Notice(text('Draft copied to clipboard.'));
    } catch {
      new Notice(text('Could not copy the draft.'));
    }
  };

  const resumeWorkspaceNoteDraft = (key: string) => {
    reconcileDraftFiles(app, boardFile);
    const draft = getDraft(key);
    if (!draft || draft.latestMissing || draft.loading || draft.saving) return;

    const currentItem = itemsById.get(draft.cardId)?.item;
    const identityMatches = items.filter((entry) => cardIdentity(entry.item) === draft.cardIdentity);
    const item = currentItem || (identityMatches.length === 1 ? identityMatches[0].item : undefined);
    if (!item) return;
    setWorkspaceNoteSelections((current) => ({ ...current, [item.id]: draft.file }));
    workspace.openDetails(item.id);
    putDraft(guardDraft({
      ...draft,
      cardId: item.id,
      cardIdentity: cardIdentity(item),
      cardTitleRaw: item.data.titleRaw,
      editing: true,
      updatedAt: Date.now(),
    }));
  };

  const useLatestAsWorkspaceNoteBase = async (key: string, displayedLatest: WorkspaceNoteSnapshot) => {
    const draft = getDraft(key);
    if (draft?.status !== 'conflict' || draft.latestSnapshot !== displayedLatest) return;
    try {
      const latestSnapshot = await readWorkspaceNote(app, draft.file);
      const current = getDraft(key);
      if (current?.status !== 'conflict' || current.latestSnapshot !== displayedLatest) return;

      if (latestSnapshot.path !== displayedLatest.path || latestSnapshot.markdown !== displayedLatest.markdown) {
        putDraft({ ...current, latestSnapshot });
        return;
      }
      putDraft({
        ...current,
        notePath: latestSnapshot.path,
        snapshot: latestSnapshot,
        latestSnapshot: undefined,
        textBeforeReconcile: current.text,
        conflictReason: undefined,
        status: 'editing',
        statusMessage: undefined,
        updatedAt: Date.now(),
      });
    } catch {
      await refreshLatestForDraft(key);
    }
  };

  const addTaskToWorkspaceNote = async (path: string) => {
    if (!activeItem) return;
    const file = fileForPath(path);
    if (!file || file.path !== path || !isLiveNoteFile(app, file)) return;
    const found = draftForFile(file);
    const draft = found?.snapshot && found.editing ? found : await editWorkspaceNote(activeItem, path, file);
    if (!draft) return;
    const current = getDraft(draft.key);
    if (!current?.editing || current.loading) return;
    const prefix = current.text && !current.text.endsWith('\n') ? '\n' : '';
    updateWorkspaceNoteText(path, `${current.text}${prefix}- [ ] `);
  };

  const previewWorkspaceNote = async (path: string) => {
    const file = fileForPath(path);
    if (!file) return;
    const pending = { file, path, loading: true };
    setWorkspaceNotePreview(pending);
    const snapshot = await readWorkspaceNote(app, file).catch(() => undefined);
    setWorkspaceNotePreview((current) => current === pending
      ? { file, path, loading: false, text: snapshot && workspaceNoteText(snapshot.markdown) }
      : current);
  };

  const bindWorkspaceNote = () => {
    if (!activeItem) return;
    startLinkCardToNote({
      app: view.app,
      stateManager,
      cardId: activeItem.id,
      boardLeaf: view.leaf,
    });
  };

  const createWorkspaceNote = async () => {
    if (!activeItem) return;

    const item = activeItem;
    const itemId = item.id;
    const boardPath = workspace.boardPath;
    const inlineTitle = activeTitle?.title || titleLine(item);
    setWorkspaceNoteStatuses((current) => ({
      ...current,
      [itemId]: { kind: 'creating', message: text('Creating note…') },
    }));

    try {
      const result = await createNoteFromCard({ app: view.app, stateManager, item, inlineTitle });
      if (sourceBoardPathRef.current !== boardPath) return;

      const path = result.file?.path;
      if (result.status === 'error' || result.status === 'skipped') {
        setWorkspaceNoteStatuses((current) => ({
          ...current,
          [itemId]: { kind: 'error', message: result.message || text('Could not create the note.') },
        }));
        return;
      }
      if (!path) {
        setWorkspaceNoteStatuses((current) => ({
          ...current,
          [itemId]: { kind: 'error', message: text('The created note path is unavailable.') },
        }));
        return;
      }

      const createdFile = result.file instanceof TFile && isLiveNoteFile(app, result.file) ? result.file : undefined;
      const isUnlinked = result.status === 'created-unlinked';
      const message = isUnlinked
        ? text('Note created but could not be linked: {path}').replace('{path}', path)
        : text('Note created: {path}').replace('{path}', path);
      setWorkspaceNoteStatuses((current) => ({
        ...current,
        [itemId]: { kind: isUnlinked ? 'created-unlinked' : 'created', message },
      }));

      const createdChoice = createdFile ? { path, file: createdFile } : undefined;
      if (isUnlinked && createdChoice) {
        setWorkspaceNoteFilesByCard((current) => ({ ...current, [itemId]: createdChoice }));
      }
      if (!createdFile) return;

      setWorkspaceNoteSelections((current) => ({ ...current, [itemId]: createdFile }));
      const cardStillOpen = activeItemIdRef.current === itemId && itemsByIdRef.current.has(itemId);
      if (cardStillOpen) await editWorkspaceNote(item, path, createdFile);
    } catch {
      if (sourceBoardPathRef.current !== boardPath) return;
      setWorkspaceNoteStatuses((current) => ({
        ...current,
        [itemId]: { kind: 'error', message: text('Could not create the note.') },
      }));
    }
  };

  const openSummary = () => {
    setSummaryLoadedContextKey('');
    setSummarySelectionMessage('');
    workspace.showSummary();
  };

  const summaryEntries = workspace.view === 'summary' ? workspace.agenda.map((entry) => {
    const item = itemsById.get(entry.itemId)?.item;
    const cached = sourceStates.get(entry.itemId);
    const sourceLink = item && cached?.item === item && cached.result?.rawMarkdown != null
      ? cached.result.sourceLink
      : undefined;
    return { ...entry, sourceLink };
  }) : [];
  const hasSummaryTopics = summaryEntries.length > 0;
  const summary = hasSummaryTopics ? buildMeetingSummary(summaryEntries, sourceLabels()) : '';
  const summaryNoteTargets = new Map<string, TFile>();
  if (workspace.view === 'summary') {
    workspace.agenda.forEach((entry) => {
      const item = itemsById.get(entry.itemId)?.item;
      if (!item) return;
      getWorkspaceNoteFiles(app, boardFile, item.data.titleRaw, dateTrigger)
        .forEach((file) => summaryNoteTargets.set(file.path, file));
    });
  }
  const copyMeetingSummary = async () => {
    if (summaryLinksPending || !summary.trim()) return;
    try {
      const clipboard = view.containerEl.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard?.writeText) throw new Error('Clipboard is unavailable');
      await clipboard.writeText(summary);
      setSummarySelectionMessage(text('Markdown copied to clipboard.'));
    } catch {
      if (summaryMarkdownDetailsRef.current) summaryMarkdownDetailsRef.current.open = true;
      summaryTextRef.current?.focus();
      summaryTextRef.current?.select();
      setSummarySelectionMessage(text('Could not copy Markdown. The preview is selected; copy it manually.'));
    }
  };
  const currentTopicIndex = topic
    ? workspace.agenda.findIndex((entry) => entry.itemId === topic.itemId)
    : -1;
  const currentTopicPosition = currentTopicIndex >= 0 ? currentTopicIndex + 1 : 0;
  const previousTopic = currentTopicIndex > 0 ? workspace.agenda[currentTopicIndex - 1] : undefined;
  const nextTopic = currentTopicIndex >= 0 ? workspace.agenda[currentTopicIndex + 1] : undefined;
  const detailItemIsInAgenda = activeItem
    ? workspace.agenda.some((entry) => entry.itemId === activeItem.id)
    : false;
  const cardSubtasks = activeItem ? getCardSubtasks(activeItem).length : 0;
  const noteFirst = !!selectedWorkspaceNote && !!activeTitle &&
    (cardSubtasks > 0 || activeTitle.description.length > 180 || activeTitle.description.split('\n').length > 2);
  const cardContext = activeItem && activeTitle && (
    <>
      {activeTitle.description && (
        <div className="kanban-plugin__workspace-description">
          <MarkdownRenderer markdownString={activeTitle.description} />
        </div>
      )}
      <Subtasks item={activeItem} doneSymbols={doneSymbols} cancelledSymbols={cancelledSymbols} />
    </>
  );

  return (
    <aside
      ref={paneRef}
      className={classcat(['kanban-plugin__workspace-pane', workspace.isExpanded && 'is-expanded'])}
      data-testid="board-workspace-pane"
      data-workspace-mode={workspace.view}
      data-capture-context={activeCapturedContext ? 'note' : undefined}
      data-details-only={workspace.detailsOnly ? 'true' : undefined}
      aria-labelledby={headingId}
      data-view={workspace.view}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (workspace.isExpanded) workspace.toggleExpanded();
        else returnToBoard();
      }}
    >
      <header className="kanban-plugin__workspace-header">
        <button type="button" className="kanban-plugin__workspace-quiet" data-workspace-action="return-to-board" onClick={returnToBoard}>
          <span aria-hidden="true"><Icon name="lucide-arrow-left" /></span>{text('Return to board')}
        </button>
        <h2 id={headingId} ref={headingRef} tabIndex={-1}
          className={classcat(['kanban-plugin__workspace-heading',
            !workspace.detailsOnly && workspace.view !== 'summary' && 'kanban-plugin__workspace-sr-heading'])}>
          {workspaceTitle}
        </h2>
        {!workspace.detailsOnly && <div className="kanban-plugin__workspace-tabs" role="group" aria-label={text('Board workspace')}>
          <button
            type="button"
            aria-pressed={workspace.view === 'details'}
            className={classcat({ 'is-active': workspace.view === 'details' })}
            data-workspace-action="show-details"
            onClick={() => workspace.openDetails()}
          >
            {text('Card')}
          </button>
          <button
            type="button"
            aria-pressed={workspace.view === 'discussion'}
            className={classcat({ 'is-active': workspace.view === 'discussion' })}
            data-workspace-action={workspace.view === 'summary' ? 'back-to-discussion' : 'show-discussion'}
            onClick={() => workspace.view === 'summary' ? workspace.backToDiscussion() : workspace.openDiscussion()}
          >
            {workspace.view === 'summary' && <span aria-hidden="true"><Icon name="lucide-arrow-left" /></span>}
            {text('Discussion')}{workspace.agendaCount > 0 && <span className="kanban-plugin__workspace-count">{workspace.agendaCount}</span>}
          </button>
        </div>}
      </header>

      {workspace.view === 'details' && (
        <div className="kanban-plugin__workspace-scroll">
          {activeItem && activeEntry && activeTitle ? (
            <article className="kanban-plugin__workspace-details" aria-labelledby={cardTitleId} data-workspace-detail-item={activeItem.id}>
              <div className="kanban-plugin__workspace-detail-topline">
                <p className="kanban-plugin__workspace-eyebrow">
                  {activeEntry.laneTitle} · {describeTaskStatus(getTaskStatusLabel(activeItem, topicTaskStatusSettings))}
                </p>
              </div>

              <div id={cardTitleId} className="kanban-plugin__workspace-card-title">
                <MarkdownRenderer markdownString={activeTitle.title} />
              </div>


              {getCardDateFields(activeItem).length > 0 && (
                <dl className="kanban-plugin__workspace-dates">
                  {getCardDateFields(activeItem).map((field) => (
                    <div key={field.key}>
                      <dt>{text(field.label)}</dt>
                      <dd>{field.key === 'time'
                        ? field.value
                        : formatWorkspaceDate(field.value, dateFormat, dateDisplayFormat)}</dd>
                    </div>
                  ))}
                </dl>
              )}

              {getCardRecurrence(activeItem) && (
                <p className="kanban-plugin__workspace-repeat">
                  <span aria-hidden="true">⟳</span> {text('Repeat')} · {getCardRecurrence(activeItem)}
                </p>
              )}

              {noteFirst ? (
                <details className="kanban-plugin__workspace-card-context" key={activeItem.id}>
                  <summary>{text('Card details')}{cardSubtasks > 0 && (
                    <small>{withCount(text('Subtasks: {count}'), { count: cardSubtasks })}</small>
                  )}</summary>
                  {cardContext}
                </details>
              ) : cardContext}

              <CardTaskContext
                key={JSON.stringify([boardFile.path, activeItem.id, activeItem.data.checkChar, activeItem.data.titleRaw.split('\n', 1)[0], activeItem.data.blockId])}
                app={app} path={boardFile.path} item={activeItem}
              />

              <div className="kanban-plugin__workspace-actions">
                <button
                  type="button"
                  className="kanban-plugin__workspace-agenda-toggle"
                  data-workspace-action={detailItemIsInAgenda ? 'remove-agenda' : 'add-agenda'}
                  aria-pressed={detailItemIsInAgenda}
                  onClick={() => detailItemIsInAgenda
                    ? workspace.removeFromAgenda(activeItem.id)
                    : addCurrentToAgenda()}
                >
                  <span aria-hidden="true"><Icon name={detailItemIsInAgenda ? 'lucide-check' : 'lucide-plus'} /></span>
                  {detailItemIsInAgenda ? text('Remove from agenda') : text('Add to agenda')}
                </button>
                {detailItemIsInAgenda && workspace.enabled && (
                  <button
                    type="button"
                    data-workspace-action="discuss-added-card"
                    onClick={() => workspace.openDiscussion(activeItem.id)}
                  >
                    {text('Go to discussion')}<span aria-hidden="true"><Icon name="lucide-arrow-right" /></span>
                  </button>
                )}
                {activeCapturedContext?.returnToNote && (
                  <button
                    type="button"
                    data-workspace-action="return-to-note"
                    onClick={() => { void returnToNote(); }}
                  >
                    {text('Return to note')}
                  </button>
                )}
                {activeCapturedContext?.createAnother && !noteSourceLink && (
                  <button
                    type="button"
                    data-workspace-action="create-another"
                    onClick={() => { void createAnotherFromSource(); }}
                  >
                    {text('Create another card from this note')}
                  </button>
                )}
              </div>

              <BoardNoteEditor
                key={activeItem.id}
                editorId={view.id + '-workspace-note'}
                files={workspaceNoteFiles}
                selectedPath={selectedWorkspaceNote?.path || ''}
                draft={activeWorkspaceNoteDraft}
                drafts={workspaceNoteDraftSummaries}
                conflict={activeWorkspaceNoteConflict}
                creationStatus={activeWorkspaceNoteStatus}
                isExpanded={workspace.isExpanded}
                previewText={workspaceNotePreview && selectedWorkspaceNote && workspaceNotePreview.file === selectedWorkspaceNote.file &&
                  workspaceNotePreview.path === selectedWorkspaceNote.path
                  ? workspaceNotePreview.text : undefined}
                previewLoading={!!workspaceNotePreview && !!selectedWorkspaceNote &&
                  workspaceNotePreview.file === selectedWorkspaceNote.file && workspaceNotePreview.path === selectedWorkspaceNote.path &&
                  workspaceNotePreview.loading}
                onSelectFile={(path) => setWorkspaceNoteSelections((current) => ({ ...current, [activeItem.id]: fileForPath(path) }))}
                onCreate={() => { void createWorkspaceNote(); }}
                onEdit={(file, path) => { void editWorkspaceNote(activeItem, path, file); }}
                onDraftChange={(path, value) => updateWorkspaceNoteText(path, value)}
                onSave={confirmWorkspaceNoteWrite}
                onClose={closeWorkspaceNoteEditor}
                onToggleExpanded={workspace.toggleExpanded}
                onResumeDraft={resumeWorkspaceNoteDraft}
                onCopyDraft={(key) => { void copyWorkspaceNoteDraft(key); }}
                onReadLatest={(key) => { void refreshLatestForDraft(key); }}
                onCompare={(key) => { void refreshLatestForDraft(key); }}
                onUseLatestAsBase={(key, latest) => { void useLatestAsWorkspaceNoteBase(key, latest); }}
                onAddTask={(path) => { void addTaskToWorkspaceNote(path); }}
                onBind={bindWorkspaceNote}
                onPreview={(path) => { void previewWorkspaceNote(path); }}
              />

              {noteSourceLink && (
                <NoteSourceDisclosure
                  itemId={activeItem.id}
                  sourceItem={activeItem}
                  boardPath={workspace.boardPath}
                  sourceLink={noteSourceLink}
                  onCreateAnother={(activeCapturedContext?.createAnother || onCreateAnother)
                    ? () => { void createAnotherFromSource(); }
                    : undefined}
                />
              )}
              <SourceDisclosure
                itemId={activeItem.id}
                sourceItem={activeItem}
                sourceState={activeSource}
                loadSource={loadSource}
              />
            </article>
          ) : (
            <>
              <div className="kanban-plugin__workspace-empty" role="status">
                <p>{text(workspace.activeItemId ? 'Card no longer available' : 'Select a card on the board')}</p>
                {workspace.activeItemId && <button type="button" onClick={() => workspace.openDiscussion()}>{text('Continue discussion')}</button>}
              </div>
              <BoardNoteDraftList
                drafts={workspaceNoteDraftSummaries}
                onResumeDraft={resumeWorkspaceNoteDraft}
                onCopyDraft={(key) => { void copyWorkspaceNoteDraft(key); }}
              />
            </>
          )}
        </div>
      )}

      {workspace.view === 'discussion' && (
        <DiscussionView
          workspace={workspace}
          itemsById={itemsById}
          topic={topic}
          topicEntry={topicEntry}
          topicItem={topicItem}
          topicTitle={topicTitle}
          topicPosition={currentTopicPosition}
          previousTopicId={previousTopic?.itemId}
          nextTopicId={nextTopic?.itemId}
          doneSymbols={doneSymbols}
          cancelledSymbols={cancelledSymbols}
          dateFormat={dateFormat}
          dateDisplayFormat={dateDisplayFormat}
          onReturnToCard={returnToCard}
          onSelectCardsOnBoard={onSelectCardsOnBoard}
          onOpenSummary={openSummary}
          fromSummary={summaryReturn.current?.board === boardFile}
        />
      )}

      {workspace.view === 'summary' && (
        <section ref={summarySection} className="kanban-plugin__workspace-summary" aria-labelledby={headingId}>

          {hasSummaryTopics ? (
            <>
              {(summaryLinksPending || workspace.hideDrafts) && (
                <p className="kanban-plugin__workspace-hint" role="status" aria-live="polite">
                  {summaryLinksPending
                    ? text('Loading summary links…')
                    : text('The summary includes decisions and next steps hidden in discussion.')}
                </p>
              )}
              <DiscussionSummarySave
                key={boardFile.path}
                destination={summaryDestination}
                app={app}
                board={boardFile}
                summary={summary}
                linkedNotes={[...summaryNoteTargets.values()]}
                disabled={summaryLinksPending}
              >
                <button type="button" className="kanban-plugin__workspace-quiet"
                  data-workspace-action="copy-markdown" disabled={summaryLinksPending}
                  onClick={() => { void copyMeetingSummary(); }}>
                  <span aria-hidden="true"><Icon name="lucide-copy" /></span>{text('Copy Markdown')}
                </button>
              </DiscussionSummarySave>
              <span className="kanban-plugin__workspace-live" aria-live="polite">{summarySelectionMessage}</span>
            </>
          ) : (
            <p className="kanban-plugin__workspace-empty" data-workspace-empty-summary role="status">
              {text('There are no topics in this meeting summary yet.')}
            </p>
          )}
          {hasSummaryTopics && (
            <ol className="kanban-plugin__workspace-summary-list" data-workspace-summary-list>
              {summaryEntries.map((entry) => (
                <li key={entry.itemId} data-workspace-summary-entry data-card-id={entry.itemId}>
                  <div className="kanban-plugin__workspace-summary-entry-head">
                    <h3 data-summary-topic-title dir="auto">{entry.title}</h3>
                    <span className="kanban-plugin__workspace-summary-status">
                      {entry.status === 'pending' ? text('Not discussed') : describeStatus(entry.status)}
                    </span>
                    <button type="button" className="kanban-plugin__workspace-quiet"
                      data-workspace-action="edit-topic" data-card-id={entry.itemId}
                      aria-label={text('Edit topic') + ' · ' + entry.title}
                      onClick={() => {
                        summaryReturn.current = { board: boardFile, itemId: entry.itemId, top: summarySection.current?.scrollTop ?? 0 };
                        workspace.setTopic(entry.itemId);
                      }}
                    ><span aria-hidden="true"><Icon name="lucide-pencil" /></span>{text('Edit')}</button>
                  </div>
                  {entry.sourceLink ? (
                    <div className="kanban-plugin__workspace-summary-source">
                      <MarkdownRenderer markdownString={entry.sourceLink} />
                    </div>
                  ) : !summaryLinksPending && (
                    <p className="kanban-plugin__workspace-hint">{text('Source unavailable')}</p>
                  )}
                  {entry.decision && (
                    <div className="kanban-plugin__workspace-summary-draft">
                      <strong>{text('Decision')}</strong>
                      <p dir="auto">{entry.decision}</p>
                    </div>
                  )}
                  {entry.nextStep && (
                    <div className="kanban-plugin__workspace-summary-draft">
                      <strong>{text('Next step')}</strong>
                      {entry.nextStepAsTask && meetingTaskText(entry.nextStep)
                        ? <code dir="auto" data-summary-task-preview>{nextStepMarkdown(entry.nextStep, '', true).trim()}</code>
                        : <p dir="auto">{entry.nextStep}</p>}
                      {meetingTaskText(entry.nextStep) && (
                        <label className="kanban-plugin__workspace-summary-task">
                          <input type="checkbox" checked={!!entry.nextStepAsTask}
                            aria-label={text('Save as a task in the summary') + ' · ' + entry.title}
                            onChange={(event) => {
                              setSummarySelectionMessage('');
                              workspace.setNextStepAsTask(entry.itemId, event.currentTarget.checked);
                            }} />
                          {text('Save as a task in the summary')}
                        </label>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {hasSummaryTopics && (
            <details
              ref={summaryMarkdownDetailsRef}
              className="kanban-plugin__workspace-summary-markdown"
              data-workspace-markdown-preview
            >
              <summary data-workspace-action="markdown-preview">{text('Markdown preview')}</summary>
              <textarea
                ref={summaryTextRef}
                className="kanban-plugin__workspace-markdown"
                data-workspace-preview="markdown"
                aria-label={text('Meeting summary Markdown')}
                readOnly
                disabled={summaryLinksPending}
                value={summary}
                rows={Math.min(24, Math.max(8, summary.split('\n').length + 1))}
                onFocus={() => setSummarySelectionMessage('')}
              />
              <div className="kanban-plugin__workspace-actions">
                <button
                  type="button"
                  data-workspace-action="select-markdown"
                  disabled={summaryLinksPending}
                  onClick={() => {
                    summaryTextRef.current?.focus();
                    summaryTextRef.current?.select();
                    setSummarySelectionMessage(text('Markdown selected. Copy it manually.'));
                  }}
                >
                  {text('Select Markdown')}
                </button>
              </div>
            </details>
          )}
        </section>
      )}
      {workspace.view !== 'details' && (
        <BoardNoteDraftList
          drafts={workspaceNoteDraftSummaries}
          onResumeDraft={resumeWorkspaceNoteDraft}
          onCopyDraft={(key) => { void copyWorkspaceNoteDraft(key); }}
        />
      )}
    </aside>
  );
}

interface SubtasksProps {
  item: Item;
  doneSymbols: string[];
  cancelledSymbols: string[];
}

function Subtasks({ item, doneSymbols, cancelledSymbols }: SubtasksProps) {
  const subtasks = getCardSubtasks(item);
  if (subtasks.length === 0) return null;

  return (
    <section className="kanban-plugin__workspace-subtasks" aria-label={text('Subtasks')}>
      <h3>{withCount(text('Subtasks: {count}'), { count: subtasks.length })}</h3>
      <ul>
        {subtasks.map((subtask, index) => {
          const status = getCheckCharKind(subtask.checkChar, doneSymbols, cancelledSymbols);
          return (
            <li key={`${subtask.lineIndex}-${index}`}>
              <span className={classcat([
                'kanban-plugin__workspace-task-mark',
                status === 'done' && 'is-done',
                status === 'cancelled' && 'is-cancelled',
              ])} aria-label={describeTaskStatus(status)}>
                {status === 'done' ? '✓' : status === 'cancelled' ? '−' : '○'}
              </span>
              <span className="kanban-plugin__workspace-subtask-content">
                <MarkdownRenderer markdownString={subtask.text.trim()} />
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface SourceDisclosureProps {
  itemId: string;
  sourceItem: Item;
  sourceState?: SourceState;
  loadSource(itemId: string): Promise<BoardWorkspaceSource | null>;
}

function SourceDisclosure({ itemId, sourceItem, sourceState, loadSource }: SourceDisclosureProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [itemId]);
  useEffect(() => {
    if (open && sourceState?.item !== sourceItem && !sourceState?.loading) void loadSource(itemId);
  }, [itemId, loadSource, open, sourceItem, sourceState]);

  return (
    <details
      className="kanban-plugin__workspace-source"
      data-workspace-action="toggle-source"
      open={open}
      onToggle={(event) => {
        const shouldOpen = (event.currentTarget as HTMLDetailsElement).open;
        setOpen(shouldOpen);
        if (shouldOpen && sourceState?.result?.rawMarkdown == null && !sourceState?.loading) void loadSource(itemId);
      }}
    >
      <summary>{text('Show card Markdown')}</summary>
      {sourceState?.loading && <p className="kanban-plugin__workspace-hint" role="status">{text('Loading source')}</p>}
      {sourceState?.failed && <p className="kanban-plugin__workspace-hint" role="status">{text('Source unavailable')}</p>}
      {sourceState?.result && (
        <>
          {sourceState.result.sourceLink && (
            <div className="kanban-plugin__workspace-source-link">
              <span>{text('Source')}</span>
              <MarkdownRenderer markdownString={sourceState.result.sourceLink} />
            </div>
          )}
          {sourceState.result.path && (
            <p className="kanban-plugin__workspace-source-path">{sourceState.result.path}</p>
          )}
          {sourceState.result.rawMarkdown === null
            ? <p className="kanban-plugin__workspace-hint">{text('Source unavailable')}</p>
            : <pre dir="auto" data-workspace-source="markdown">{sourceState.result.rawMarkdown}</pre>}
        </>
      )}
    </details>
  );
}

interface NoteSourceDisclosureProps {
  itemId: string;
  sourceItem: Item;
  boardPath: string;
  sourceLink: string;
  onCreateAnother?(): void;
}

interface NoteExcerptState {
  itemId: string;
  loading: boolean;
  excerpt?: string;
  failed?: boolean;
}

function NoteSourceDisclosure({ itemId, sourceItem, boardPath, sourceLink, onCreateAnother }: NoteSourceDisclosureProps) {
  const { view } = useContext(KanbanContext);
  const [excerptOpen, setExcerptOpen] = useState(false);
  const [excerptState, setExcerptState] = useState<NoteExcerptState | null>(null);
  const requestSequence = useRef(0);
  const target = useMemo(() => splitLinkTarget(sourceLink), [sourceLink]);
  const currentExcerpt = excerptState?.itemId === itemId ? excerptState : null;
  const sourceFile = target
    ? view.app.metadataCache.getFirstLinkpathDest(target.path, boardPath)
    : null;
  const sourceFileIsMarkdown = sourceFile instanceof TFile && sourceFile.extension === 'md';

  const loadExcerpt = useCallback(async () => {
    const request = ++requestSequence.current;
    setExcerptState({ itemId, loading: true });
    try {
      if (!target) throw new Error('Invalid note source');
      const file = view.app.metadataCache.getFirstLinkpathDest(target.path, boardPath);
      if (!(file instanceof TFile) || file.extension !== 'md') throw new Error('Source note is unavailable');
      const markdown = await view.app.vault.cachedRead(file);
      if (request !== requestSequence.current) return;
      setExcerptState({ itemId, loading: false, excerpt: extractSourceExcerpt(markdown, target) });
    } catch {
      if (request === requestSequence.current) setExcerptState({ itemId, loading: false, failed: true });
    }
  }, [boardPath, itemId, target, view]);

  useEffect(() => {
    requestSequence.current += 1;
    setExcerptOpen(false);
    setExcerptState(null);
  }, [itemId, sourceItem, sourceLink]);

  useEffect(() => {
    if (excerptOpen && !currentExcerpt) {
      void loadExcerpt();
    }
  }, [currentExcerpt, excerptOpen, loadExcerpt]);

  const openSourceNote = async () => {
    if (!target || !(sourceFile instanceof TFile) || sourceFile.extension !== 'md' ||
        view.app.vault.getAbstractFileByPath(sourceFile.path) !== sourceFile) {
      new Notice(text('Source unavailable'));
      return;
    }

    const fragment = target.blockId
      ? `#^${target.blockId}`
      : target.heading
        ? `#${target.heading}`
        : '';
    let openSubpath = false;
    if (fragment) {
      const fileCache = view.app.metadataCache.getFileCache(sourceFile);
      const parsed = parseLinktext(sourceFile.path + fragment);
      openSubpath = !!fileCache && !!resolveSubpath(fileCache, parsed.subpath);
      if (!openSubpath) new Notice(text('Source section was not found. Opening the note instead.'));
    }

    const { workspace } = view.app;
    const eState = openSubpath ? { subpath: fragment } : undefined;
    const existing = workspace.getLeavesOfType('markdown').find(leaf =>
      leaf.getRoot() === view.leaf.getRoot() && leaf.getViewState().state?.file === sourceFile.path
    );
    try {
      if (existing) {
        await workspace.revealLeaf(existing);
        workspace.setActiveLeaf(existing, { focus: true });
        if (eState) existing.setEphemeralState(eState);
      } else {
        await workspace.getLeaf('tab').openFile(sourceFile, { active: true, eState });
      }
    } catch (error) {
      new Notice(error instanceof Error ? error.message : text('Source unavailable'));
    }
  };

  return (
    <section
      className="kanban-plugin__workspace-source kanban-plugin__workspace-note-source"
      data-workspace-source="note"
      data-workspace-item-id={itemId}
    >
      <div className="kanban-plugin__workspace-source-link">
        <span>{text('Source')}</span>
        <code className="kanban-plugin__workspace-source-path" dir="auto">{sourceLink}</code>
      </div>
      {!sourceFileIsMarkdown && (
        <p className="kanban-plugin__workspace-hint" role="status">{text('Source unavailable')}</p>
      )}
      <div className="kanban-plugin__workspace-actions">
        <button
          type="button"
          data-workspace-action="open-source-note"
          disabled={!sourceFileIsMarkdown}
          onClick={() => { void openSourceNote(); }}
        >
          {text('Open source')}
        </button>
        {onCreateAnother && (
          <button
            type="button"
            data-workspace-action="create-another"
            onClick={onCreateAnother}
          >
            {text('Create another card from this note')}
          </button>
        )}
      </div>
      <details
        className="kanban-plugin__workspace-note-fragment"
        data-workspace-source="note-fragment"
        open={excerptOpen}
        onToggle={(event) => setExcerptOpen((event.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>{text('Excerpt')}</summary>
        {currentExcerpt?.loading && <p className="kanban-plugin__workspace-hint" role="status">{text('Loading source')}</p>}
        {currentExcerpt?.failed && <p className="kanban-plugin__workspace-hint" role="status">{text('Source unavailable')}</p>}
        {currentExcerpt?.excerpt && (
          <pre dir="auto" aria-label={text('Source note excerpt')} data-workspace-source="note-excerpt">
            {currentExcerpt.excerpt}
          </pre>
        )}
      </details>
    </section>
  );
}

interface DiscussionViewProps {
  workspace: BoardWorkspaceProps['workspace'];
  itemsById: Map<string, BoardWorkspaceItem>;
  topic?: BoardAgendaItem;
  topicEntry?: BoardWorkspaceItem;
  topicItem?: Item;
  topicTitle: { title: string; description: string } | null;
  topicPosition: number;
  previousTopicId?: string;
  nextTopicId?: string;
  doneSymbols: string[];
  cancelledSymbols: string[];
  dateFormat: string;
  dateDisplayFormat: string;
  onReturnToCard(itemId: string | null): void;
  onSelectCardsOnBoard(): void;
  onOpenSummary(): void;
  fromSummary: boolean;
}

function DiscussionView({
  workspace,
  itemsById,
  topic,
  topicEntry,
  topicItem,
  topicTitle,
  topicPosition,
  previousTopicId,
  nextTopicId,
  doneSymbols,
  cancelledSymbols,
  dateFormat,
  dateDisplayFormat,
  onReturnToCard,
  onSelectCardsOnBoard,
  onOpenSummary,
  fromSummary,
}: DiscussionViewProps) {
  const { view } = useContext(KanbanContext);
  const topicTitleId = view.id + '-workspace-topic-title';
  const [agendaVisible, setAgendaVisible] = useState(true);
  const topicPanelRef = useRef<HTMLElement>(null);
  const agendaRef = useRef<HTMLElement>(null);
  const agendaId = view.id + '-workspace-agenda';
  const restoreRow = useRef<number | 'selected' | null>(null);
  const focusTopic = useRef(false);

  useLayoutEffect(() => {
    if (restoreRow.current !== null) {
      const row = restoreRow.current;
      restoreRow.current = null;
      const rows = agendaRef.current?.querySelectorAll<HTMLButtonElement>('[data-workspace-action="select-agenda-item"]');
      const target = row === 'selected'
        ? agendaRef.current?.querySelector<HTMLButtonElement>('[aria-current="step"]')
        : rows?.[Math.min(row, rows.length - 1)];
      (target ?? topicPanelRef.current?.querySelector<HTMLButtonElement>('[data-workspace-action="select-cards-on-board"]'))
        ?.focus();
    }
    if (!focusTopic.current) return;
    focusTopic.current = false;
    const panel = topicPanelRef.current;
    const content = panel?.querySelector<HTMLElement>('.kanban-plugin__workspace-topic-content');
    if (content) content.scrollTop = 0;
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView?.({ block: 'nearest' });
  }, [agendaVisible, topic?.itemId, workspace.agendaCount]);

  const goToTopic = (id: string) => {
    if (id === topic?.itemId && !agendaVisible) {
      topicPanelRef.current?.focus();
      return;
    }
    focusTopic.current = true;
    setAgendaVisible(false);
    workspace.setTopic(id);
  };
  const taskStatusSettings = {
    coreStatuses: [...doneSymbols, ...cancelledSymbols].map((symbol) => ({
      symbol,
      type: doneSymbols.includes(symbol) ? 'DONE' : 'CANCELLED',
    })),
  };

  return (
    <div className="kanban-plugin__workspace-discussion">
      {topic && <div className="kanban-plugin__workspace-session-bar">
        <div className="kanban-plugin__workspace-progress">
          <progress aria-label={text('Agenda')} value={workspace.discussedCount} max={workspace.agendaCount} />
          <strong>{withCount(text('Discussed {count} of {total}'), {
            count: workspace.discussedCount,
            total: workspace.agendaCount,
          })}</strong>
          {workspace.deferredCount > 0 && (
            <span className="kanban-plugin__workspace-deferred-count">
              · {withCount(text('Deferred {count}'), { count: workspace.deferredCount })}
            </span>
          )}
        </div>
        <div className="kanban-plugin__workspace-session-actions">
          <button type="button" className="kanban-plugin__workspace-quiet" aria-pressed={workspace.hideDrafts} onClick={workspace.toggleHideDrafts}>
            {workspace.hideDrafts ? text('Show drafts') : text('Hide drafts')}
          </button>
          <button type="button" className="kanban-plugin__workspace-summary-link" data-workspace-action="open-summary" onClick={onOpenSummary}>
            <span aria-hidden="true"><Icon name="lucide-file-text" /></span>
            {text(fromSummary ? 'Return to summary' : 'Summary')}
          </button>
        </div>
        <p className="kanban-plugin__workspace-hint kanban-plugin__workspace-session-hint" data-workspace-hint="session-lifetime" role="note">
          {text('Saved until this tab closes. Save the summary to keep it.')}
        </p>
      </div>}

      <div className={classcat(['kanban-plugin__workspace-discussion-grid', !topic && 'is-empty'])}>
        {topic && <section ref={agendaRef} id={agendaId} className={classcat([
          'kanban-plugin__workspace-agenda',
          !agendaVisible && 'is-hidden-narrow',
        ])} aria-label={text('Agenda')}>
          <div className="kanban-plugin__workspace-agenda-head">
            <h3>{text('Agenda')}</h3>
            <button
              type="button"
              className={classcat({ 'is-active': workspace.isReordering })}
              data-workspace-action="toggle-reorder"
              aria-pressed={workspace.isReordering}
              onClick={workspace.toggleReordering}
            >
              {workspace.isReordering ? text('Done') : text('Reorder agenda')}
            </button>
          </div>
          {workspace.agenda.length > 0 && (
            <ol data-workspace-agenda>
              {workspace.agenda.map((entry, index) => {
                const isMissing = !itemsById.has(entry.itemId);
                const selected = entry.itemId === topic?.itemId;
                return (
                  <li key={entry.itemId} data-agenda-item-id={entry.itemId}>
                    <div className="kanban-plugin__workspace-agenda-row">
                      <button
                        type="button"
                        data-workspace-action="select-agenda-item"
                        aria-current={selected ? 'step' : undefined}
                        aria-label={withCount(text('Agenda item {position} of {total}'), {
                          position: index + 1,
                          total: workspace.agendaCount,
                        }) + `: ${entry.title}`}
                        onClick={() => goToTopic(entry.itemId)}
                        onKeyDown={(event) => {
                          if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
                              !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                          const rows = agendaRef.current?.querySelectorAll<HTMLButtonElement>('[data-workspace-action="select-agenda-item"]');
                          if (!rows?.length) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
                            : index + (event.key === 'ArrowUp' ? -1 : 1);
                          rows[Math.max(0, Math.min(next, rows.length - 1))]?.focus();
                        }}
                      >
                        <span className="kanban-plugin__workspace-agenda-number">{index + 1}</span>
                        <span className="kanban-plugin__workspace-agenda-copy">
                          <span className="kanban-plugin__workspace-agenda-title">{entry.title}</span>
                          <small className={classcat([
                            entry.status === 'discussed' && 'is-discussed',
                            entry.status === 'deferred' && 'is-deferred',
                            isMissing && 'is-missing',
                          ])}>
                            {isMissing ? text('Card no longer available') : describeStatus(entry.status)}
                          </small>
                          {!workspace.hideDrafts && (entry.decision || entry.nextStep) && (
                            <small className="kanban-plugin__workspace-draft-preview">
                              {[entry.decision, entry.nextStep].filter(Boolean).join(' · ')}
                            </small>
                          )}
                        </span>
                      </button>
                      {workspace.isReordering && (
                        <div className="kanban-plugin__workspace-order-actions">
                          <button
                            type="button"
                            data-workspace-action="move-agenda-up"
                            aria-label={`${text('Move up')}: ${entry.title}`}
                            disabled={index === 0}
                            onClick={() => workspace.moveAgenda(entry.itemId, -1)}
                          ><span aria-hidden="true"><Icon name="lucide-chevron-up" /></span></button>
                          <button
                            type="button"
                            data-workspace-action="move-agenda-down"
                            aria-label={`${text('Move down')}: ${entry.title}`}
                            disabled={index === workspace.agenda.length - 1}
                            onClick={() => workspace.moveAgenda(entry.itemId, 1)}
                          ><span aria-hidden="true"><Icon name="lucide-chevron-down" /></span></button>
                        </div>
                      )}
                      <button
                        type="button"
                        className="kanban-plugin__workspace-agenda-remove"
                        data-workspace-action="remove-agenda-item"
                        aria-label={`${text('Remove from agenda')}: ${entry.title}`}
                        title={text('Remove from agenda')}
                        onClick={() => {
                          restoreRow.current = index;
                          workspace.removeFromAgenda(entry.itemId);
                        }}
                      ><span aria-hidden="true"><Icon name="lucide-x" /></span></button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>}

        <article
          ref={topicPanelRef}
          className="kanban-plugin__workspace-topic"
          data-agenda-topic-id={topic?.itemId}
          aria-labelledby={topicTitleId}
          tabIndex={-1}
        >
          {topic && <div className="kanban-plugin__workspace-topic-topline">
            <button
              type="button"
              className="kanban-plugin__workspace-quiet kanban-plugin__workspace-agenda-back"
              aria-controls={agendaId}
              aria-expanded={agendaVisible}
              onClick={() => {
                if (agendaVisible) focusTopic.current = true;
                else restoreRow.current = 'selected';
                setAgendaVisible(!agendaVisible);
              }}
            >
              <span aria-hidden="true"><Icon name="lucide-list" /></span>{text(agendaVisible ? 'Hide agenda' : 'Agenda')}
            </button>
            <p className="kanban-plugin__workspace-eyebrow" aria-live="polite" aria-atomic="true">
              {withCount(text('Agenda item {position} of {total}'), {
                position: topicPosition,
                total: workspace.agendaCount,
              })} · {describeStatus(topic.status)}
            </p>
            {topicItem && <button type="button" className="kanban-plugin__workspace-quiet" data-workspace-action="return-topic-to-board" onClick={() => onReturnToCard(topic.itemId)}>
              <span aria-hidden="true"><Icon name="lucide-columns-3" /></span>{text('On the board')}
            </button>}
          </div>}

          {topic ? (
            <>
              <div className="kanban-plugin__workspace-topic-content">
                {topicItem && topicEntry && topicTitle ? (
                  <>
                    <h3 id={topicTitleId}>{topicTitle.title || topic.title}</h3>
                    <p className="kanban-plugin__workspace-eyebrow">
                      {topicEntry.laneTitle} · {describeTaskStatus(getTaskStatusLabel(topicItem, taskStatusSettings))}
                    </p>
                    {topicTitle.description && (
                      <div className="kanban-plugin__workspace-description">
                        <MarkdownRenderer markdownString={topicTitle.description} />
                      </div>
                    )}
                    {getCardDateFields(topicItem).length > 0 && (
                      <dl className="kanban-plugin__workspace-dates">
                        {getCardDateFields(topicItem).map((field) => (
                          <div key={field.key}>
                            <dt>{text(field.label)}</dt>
                            <dd>{field.key === 'time'
                              ? field.value
                              : formatWorkspaceDate(field.value, dateFormat, dateDisplayFormat)}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {getCardRecurrence(topicItem) && (
                      <p className="kanban-plugin__workspace-repeat">⟳ {text('Repeat')} · {getCardRecurrence(topicItem)}</p>
                    )}
                    <Subtasks item={topicItem} doneSymbols={doneSymbols} cancelledSymbols={cancelledSymbols} />
                  </>
                ) : (
                  <div className="kanban-plugin__workspace-unresolved" role="status">
                    <h3 id={topicTitleId}>{topic.title}</h3>
                    <p>{text('Card no longer available')}</p>
                    <p>{topic.laneTitle}</p>
                  </div>
                )}

                {workspace.hideDrafts && fromSummary && <p className="kanban-plugin__workspace-hint" role="status">
                  {text('Show drafts to edit this topic.')}
                </p>}
                {!workspace.hideDrafts && (
                  <div className="kanban-plugin__workspace-notes">
                    <p className="kanban-plugin__workspace-hint">{text('Decision and next step are included in the meeting summary.')}</p>
                    <label>
                      <span>{text('Decision')}</span>
                      <textarea
                        rows={3}
                        data-agenda-field="decision"
                        placeholder={text('For example, agree on the new deadline')}
                        value={topic.decision}
                        onInput={(event) => workspace.setDecision(topic.itemId, (event.currentTarget as HTMLTextAreaElement).value)}
                      />
                    </label>
                    <label>
                      <span>{text('Next step')}</span>
                      <textarea
                        rows={3}
                        data-agenda-field="next-step"
                        placeholder={text('For example, send the plan to the team by Friday')}
                        value={topic.nextStep}
                        onInput={(event) => workspace.setNextStep(topic.itemId, (event.currentTarget as HTMLTextAreaElement).value)}
                      />
                    </label>
                  </div>
                )}
              </div>

              <footer className="kanban-plugin__workspace-topic-footer">
                <div>
                  <button
                    type="button"
                    data-workspace-action="previous-topic"
                    disabled={!previousTopicId}
                    onClick={() => previousTopicId && goToTopic(previousTopicId)}
                  >
                    <span aria-hidden="true"><Icon name="lucide-arrow-left" /></span>{text('Previous')}
                  </button>
                  {nextTopicId ? (
                    <button
                      type="button"
                      data-workspace-action="next-topic"
                      className="kanban-plugin__workspace-primary"
                      onClick={() => goToTopic(nextTopicId)}
                    >
                      {text('Next')}<span aria-hidden="true"><Icon name="lucide-arrow-right" /></span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="kanban-plugin__workspace-primary"
                      data-workspace-action="footer-open-summary"
                      onClick={onOpenSummary}
                    >
                      {text(fromSummary ? 'Return to summary' : 'Meeting summary')}
                    </button>
                  )}
                </div>
                <div>
                  <button
                    type="button"
                    className={classcat({ 'is-active': topic.status === 'deferred' })}
                    data-agenda-status="deferred"
                    aria-pressed={topic.status === 'deferred'}
                    onClick={() => workspace.setAgendaStatus(topic.itemId, topic.status === 'deferred' ? 'pending' : 'deferred')}
                  >
                    {text('Defer')}
                  </button>
                  <button
                    type="button"
                    className={classcat({ 'is-active': topic.status === 'discussed' })}
                    data-agenda-status="discussed"
                    aria-pressed={topic.status === 'discussed'}
                    onClick={() => workspace.setAgendaStatus(topic.itemId, topic.status === 'discussed' ? 'pending' : 'discussed')}
                  >
                    <span aria-hidden="true"><Icon name="lucide-check" /></span>{text('Discussed')}
                  </button>
                </div>
              </footer>
            </>
          ) : (
            <div className="kanban-plugin__workspace-empty">
              <h3 id={topicTitleId}>{text('Agenda')}</h3>
              <p className="kanban-plugin__workspace-hint" data-workspace-hint="agenda-entrypoints" role="note">
                {text('Add one card from its details, or select several cards on the board and add them to the agenda.')}
              </p>
              <button type="button" className="kanban-plugin__workspace-primary"
                data-workspace-action="select-cards-on-board" onClick={onSelectCardsOnBoard}>
                {text('Select cards on the board')}
              </button>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
