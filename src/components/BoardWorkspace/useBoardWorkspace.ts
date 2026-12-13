import type { TFile } from 'obsidian';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/compat';
import type { KanbanView } from 'src/KanbanView';

import { moveAgendaOrder, orderAgendaEntries } from './agendaOrder';
import { meetingTaskText } from './meetingActions';
import type { BoardAgendaItem, BoardWorkspaceController, BoardWorkspaceView } from './types';

interface WorkspaceSession {
  isOpen: boolean;
  activeItemId: string | null;
  view: BoardWorkspaceView;
  detailsOnly: boolean;
  topicItemId: string | null;
  agenda: BoardAgendaItem[];
  /** Includes parked entries so restoring them can recover their exact relative order. */
  agendaOrder: string[];
  removedAgenda: Record<string, BoardAgendaItem>;
  hideDrafts: boolean;
  isReordering: boolean;
  isExpanded: boolean;
}

interface ScopedWorkspaceSession {
  boardFile: TFile;
  boardPath: string;
  session: WorkspaceSession;
}

const sessionsByView = new WeakMap<KanbanView, ScopedWorkspaceSession>();

/** Drop only this leaf's ephemeral session when its view is really unloaded. */
export function forgetBoardWorkspace(view: KanbanView): void {
  sessionsByView.delete(view);
}

function getScopedSession(view: KanbanView, boardFile: TFile, boardPath: string): ScopedWorkspaceSession {
  const stored = sessionsByView.get(view);
  if (stored?.boardFile === boardFile) {
    if (stored.boardPath === boardPath) return stored;
    const renamed = { ...stored, boardPath };
    sessionsByView.set(view, renamed);
    return renamed;
  }

  const next = { boardFile, boardPath, session: createSession() };
  sessionsByView.set(view, next);
  return next;
}

interface ScrollPosition {
  element: HTMLElement;
  top: number;
  left: number;
}

function createSession(): WorkspaceSession {
  return {
    isOpen: false,
    activeItemId: null,
    view: 'details',
    detailsOnly: false,
    topicItemId: null,
    agenda: [],
    agendaOrder: [],
    removedAgenda: {},
    hideDrafts: false,
    isReordering: false,
    isExpanded: false,
  };
}

function captureScrollPositions(origin: HTMLElement): ScrollPosition[] {
  const positions: ScrollPosition[] = [];
  const ownerDocument = origin.ownerDocument;
  const ownerWindow = ownerDocument.defaultView || window;
  let element: HTMLElement | null = origin;

  while (element) {
    const style = ownerWindow.getComputedStyle(element);
    const overflow = `${style.overflow} ${style.overflowX} ${style.overflowY}`;
    const canScroll = /(auto|scroll|overlay)/.test(overflow) &&
      (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth);

    if (canScroll) {
      positions.push({ element, top: element.scrollTop, left: element.scrollLeft });
    }

    element = element.parentElement;
  }

  const documentScroller = ownerDocument.scrollingElement as HTMLElement | null;
  if (documentScroller && !positions.some((position) => position.element === documentScroller)) {
    positions.push({
      element: documentScroller,
      top: documentScroller.scrollTop,
      left: documentScroller.scrollLeft,
    });
  }

  return positions;
}

/**
 * Keeps the workspace session in memory for the lifetime of this board leaf.
 * It deliberately does not persist agenda data into the board or vault.
 */
export function useBoardWorkspace(
  view: KanbanView,
  boardFile: TFile,
  boardPath: string,
  enabled: boolean
): BoardWorkspaceController {
  const [, setRevision] = useState(0);
  const viewRef = useRef(view);
  const boardFileRef = useRef(boardFile);
  const boardPathRef = useRef(boardPath);
  const originRef = useRef<HTMLElement | null>(null);
  const originBoardFileRef = useRef(boardFile);
  const originBoardViewRef = useRef(view);
  const previousBoardFileRef = useRef(boardFile);
  const previousViewRef = useRef(view);
  const scrollPositionsRef = useRef<ScrollPosition[]>([]);
  viewRef.current = view;
  boardFileRef.current = boardFile;
  boardPathRef.current = boardPath;

  // A WeakMap keyed by the live view preserves the session across a portal
  // remount (for example, window migration) without sharing it across leaves.
  // TFile identity scopes a session across a rename and resets it on file swap.
  const session = getScopedSession(view, boardFile, boardPath).session;

  const setSession = useCallback((update: (current: WorkspaceSession) => WorkspaceSession) => {
    const activeView = viewRef.current;
    const file = boardFileRef.current;
    const path = boardPathRef.current;
    const stored = getScopedSession(activeView, file, path);
    const next = update(stored.session);
    if (next === stored.session) return;

    const nextStored = { boardFile: file, boardPath: path, session: next };
    sessionsByView.set(activeView, nextStored);
    setRevision((revision) => revision + 1);
  }, []);

  useEffect(() => {
    if (previousBoardFileRef.current !== boardFile || previousViewRef.current !== view) {
      originRef.current = null;
      scrollPositionsRef.current = [];
      originBoardFileRef.current = boardFile;
      originBoardViewRef.current = view;
      previousBoardFileRef.current = boardFile;
      previousViewRef.current = view;
    }
  }, [boardFile, view]);

  useEffect(() => {
    if (enabled) return;
    setSession((current) => current.isOpen ? { ...current, isOpen: false, detailsOnly: false } : current);
  }, [enabled]);

  const captureOrigin = useCallback((origin: HTMLElement) => {
    originRef.current = origin;
    originBoardFileRef.current = boardFileRef.current;
    originBoardViewRef.current = viewRef.current;
    scrollPositionsRef.current = captureScrollPositions(origin);
  }, []);

  const open = useCallback((itemId: string, origin: HTMLElement) => {
    if (!enabled) return;

    captureOrigin(origin);
    setSession((current) => ({
      ...current,
      isOpen: true,
      activeItemId: itemId,
      view: 'details',
      detailsOnly: false,
    }));
  }, [captureOrigin, enabled]);

  const openCapturedDetails = useCallback((itemId: string, detailsOnly: boolean) => {
    if (!enabled && !detailsOnly) return;
    setSession((current) => ({
      ...current,
      isOpen: true,
      activeItemId: itemId,
      view: 'details',
      detailsOnly,
    }));
  }, [enabled]);

  const close = useCallback((restoreFocus = true) => {
    setSession((current) => ({ ...current, isOpen: false, detailsOnly: false }));

    if (!restoreFocus) return;

    const origin = originRef.current;
    if (
      originBoardFileRef.current !== boardFileRef.current ||
      originBoardViewRef.current !== viewRef.current
    ) return;
    const positions = scrollPositionsRef.current;
    const activeView = viewRef.current;
    const activeFile = boardFileRef.current;
    const ownerWindow = activeView.containerEl.ownerDocument.defaultView || window;
    ownerWindow.requestAnimationFrame(() => {
      if (viewRef.current !== activeView || boardFileRef.current !== activeFile ||
          getScopedSession(activeView, activeFile, boardPathRef.current).session.isOpen) return;
      positions.forEach(({ element, top, left }) => {
        if (!element.isConnected) return;
        element.scrollTop = top;
        element.scrollLeft = left;
      });

      if (origin?.isConnected) {
        origin.focus({ preventScroll: true });
        if (origin.ownerDocument.activeElement === origin) return;
      }
      activeView.containerEl.querySelector<HTMLElement>('[data-workspace-discussion-toggle]')
        ?.focus({ preventScroll: true });
    });
  }, []);

  const openDiscussion = useCallback((itemId?: string, origin?: HTMLElement) => {
    if (!enabled) return;
    if (origin) captureOrigin(origin);
    setSession((current) => ({
      ...current,
      isOpen: true,
      view: 'discussion',
      detailsOnly: false,
      topicItemId: current.agenda.find((entry) => entry.itemId === itemId)?.itemId ||
        current.topicItemId || current.agenda[0]?.itemId || null,
    }));
  }, [captureOrigin, enabled]);

  const openDetails = useCallback((itemId?: string) => {
    if (!enabled) return;
    setSession((current) => ({
      ...current,
      isOpen: true,
      view: 'details',
      detailsOnly: false,
      activeItemId: itemId || current.activeItemId,
    }));
  }, [enabled]);

  const showSummary = useCallback(() => {
    setSession((current) => ({ ...current, view: 'summary', detailsOnly: false }));
  }, []);

  const backToDiscussion = useCallback(() => {
    setSession((current) => ({ ...current, view: 'discussion', detailsOnly: false }));
  }, []);

  const addToAgenda = useCallback((
    itemId: string,
    title: string,
    laneTitle: string
  ) => {
    setSession((current) => {
      const existing = current.agenda.find((entry) => entry.itemId === itemId);
      const parked = current.removedAgenda[itemId];
      const removedAgenda = { ...current.removedAgenda };
      delete removedAgenda[itemId];

      if (existing) {
        const agenda = current.agenda.map((entry) => entry.itemId === itemId
          ? { ...entry, title, laneTitle }
          : entry);
        return { ...current, agenda, removedAgenda, topicItemId: itemId };
      }

      const restored = parked
        ? { ...parked, title, laneTitle }
        : {
            itemId,
            title,
            laneTitle,
            status: 'pending' as const,
            decision: '',
            nextStep: '',
          };
      const agendaOrder = current.agendaOrder.includes(itemId)
        ? current.agendaOrder
        : [...current.agendaOrder, itemId];
      const agenda = orderAgendaEntries([...current.agenda, restored], agendaOrder);

      return { ...current, agenda, agendaOrder, removedAgenda, topicItemId: itemId };
    });
  }, []);

  const addSelectedToAgendaAndOpenDiscussion = useCallback((
    items: readonly Pick<BoardAgendaItem, 'itemId' | 'title' | 'laneTitle'>[],
    origin?: HTMLElement
  ) => {
    if (origin) captureOrigin(origin);
    let addedCount = 0;
    setSession((current) => {
      const agenda = current.agenda.slice();
      const agendaOrder = current.agendaOrder.slice();
      const removedAgenda = { ...current.removedAgenda };
      const includedIds = new Set(agenda.map((entry) => entry.itemId));
      let firstAddedItemId: string | null = null;

      items.forEach(({ itemId, title, laneTitle }) => {
        if (includedIds.has(itemId)) return;

        const parked = removedAgenda[itemId];
        agenda.push(parked
          ? { ...parked, title, laneTitle }
          : { itemId, title, laneTitle, status: 'pending', decision: '', nextStep: '' });
        if (!agendaOrder.includes(itemId)) agendaOrder.push(itemId);
        delete removedAgenda[itemId];
        includedIds.add(itemId);
        firstAddedItemId ||= itemId;
        addedCount += 1;
      });

      return {
        ...current,
        isOpen: true,
        view: 'discussion',
        detailsOnly: false,
        topicItemId: firstAddedItemId || current.topicItemId || current.agenda[0]?.itemId || null,
        agenda: orderAgendaEntries(agenda, agendaOrder),
        agendaOrder,
        removedAgenda,
      };
    });
    return addedCount;
  }, [captureOrigin, setSession]);

  const removeFromAgenda = useCallback((itemId: string) => {
    setSession((current) => {
      const index = current.agenda.findIndex((entry) => entry.itemId === itemId);
      if (index < 0) return current;

      const entry = current.agenda[index];
      const agenda = current.agenda.filter((candidate) => candidate.itemId !== itemId);
      const removedAgenda = { ...current.removedAgenda, [itemId]: entry };
      const topicItemId = current.topicItemId === itemId
        ? agenda[Math.min(index, agenda.length - 1)]?.itemId || null
        : current.topicItemId;

      return { ...current, agenda, removedAgenda, topicItemId };
    });
  }, []);

  const updateAgendaSnapshot = useCallback((itemId: string, title: string, laneTitle: string) => {
    setSession((current) => {
      let changed = false;
      const agenda = current.agenda.map((entry) => {
        if (entry.itemId !== itemId || (entry.title === title && entry.laneTitle === laneTitle)) return entry;
        changed = true;
        return { ...entry, title, laneTitle };
      });
      const parked = current.removedAgenda[itemId];
      const removedAgenda = parked && (parked.title !== title || parked.laneTitle !== laneTitle)
        ? { ...current.removedAgenda, [itemId]: { ...parked, title, laneTitle } }
        : current.removedAgenda;
      changed = changed || removedAgenda !== current.removedAgenda;

      return changed ? { ...current, agenda, removedAgenda } : current;
    });
  }, []);

  const setTopic = useCallback((itemId: string) => {
    setSession((current) => current.agenda.some((entry) => entry.itemId === itemId)
      ? { ...current, topicItemId: itemId, view: 'discussion' }
      : current);
  }, []);

  const setAgendaStatus = useCallback((itemId: string, status: BoardAgendaItem['status']) => {
    setSession((current) => ({
      ...current,
      agenda: current.agenda.map((entry) => entry.itemId === itemId ? { ...entry, status } : entry),
    }));
  }, []);

  const setDecision = useCallback((itemId: string, decision: string) => {
    setSession((current) => ({
      ...current,
      agenda: current.agenda.map((entry) => entry.itemId === itemId ? { ...entry, decision } : entry),
    }));
  }, []);

  const setNextStep = useCallback((itemId: string, nextStep: string) => {
    setSession((current) => ({
      ...current,
      agenda: current.agenda.map((entry) => entry.itemId === itemId ? {
        ...entry, nextStep, nextStepAsTask: !!entry.nextStepAsTask && !!meetingTaskText(nextStep),
      } : entry),
    }));
  }, []);

  const setNextStepAsTask = useCallback((itemId: string, enabled: boolean) => {
    setSession((current) => ({
      ...current,
      agenda: current.agenda.map((entry) => entry.itemId === itemId ? {
        ...entry, nextStepAsTask: enabled && !!meetingTaskText(entry.nextStep),
      } : entry),
    }));
  }, []);

  const moveAgenda = useCallback((itemId: string, delta: -1 | 1) => {
    setSession((current) => {
      const index = current.agenda.findIndex((entry) => entry.itemId === itemId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.agenda.length) return current;

      const agendaOrder = moveAgendaOrder(
        current.agendaOrder.length ? current.agendaOrder : current.agenda.map((entry) => entry.itemId),
        itemId,
        current.agenda[target].itemId,
        delta
      );
      const agenda = orderAgendaEntries(current.agenda, agendaOrder);
      return { ...current, agenda, agendaOrder };
    });
  }, []);

  const toggleHideDrafts = useCallback(() => {
    setSession((current) => ({ ...current, hideDrafts: !current.hideDrafts }));
  }, []);

  const toggleReordering = useCallback(() => {
    setSession((current) => ({ ...current, isReordering: !current.isReordering }));
  }, []);

  const toggleExpanded = useCallback(() => {
    setSession((current) => ({ ...current, isExpanded: !current.isExpanded }));
  }, []);

  const discussedCount = useMemo(
    () => session.agenda.filter((entry) => entry.status === 'discussed').length,
    [session.agenda]
  );
  const deferredCount = useMemo(
    () => session.agenda.filter((entry) => entry.status === 'deferred').length,
    [session.agenda]
  );

  return useMemo(() => ({
    boardPath,
    enabled,
    ...session,
    agendaCount: session.agenda.length,
    discussedCount,
    deferredCount,
    open,
    close,
    openDiscussion,
    openDetails,
    openCapturedDetails,
    showSummary,
    backToDiscussion,
    addToAgenda,
    addSelectedToAgendaAndOpenDiscussion,
    removeFromAgenda,
    updateAgendaSnapshot,
    setTopic,
    setAgendaStatus,
    setDecision,
    setNextStep,
    setNextStepAsTask,
    moveAgenda,
    toggleHideDrafts,
    toggleReordering,
    toggleExpanded,
  }), [
    addToAgenda,
    addSelectedToAgendaAndOpenDiscussion,
    backToDiscussion,
    boardPath,
    close,
    deferredCount,
    discussedCount,
    enabled,
    moveAgenda,
    removeFromAgenda,
    open,
    openDetails,
    openDiscussion,
    openCapturedDetails,
    session,
    setAgendaStatus,
    setDecision,
    setNextStep,
    setNextStepAsTask,
    setTopic,
    showSummary,
    toggleHideDrafts,
    toggleReordering,
    toggleExpanded,
    updateAgendaSnapshot,
  ]);
}
