import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/compat';

import type { BoardAgendaItem, BoardWorkspaceController, BoardWorkspaceView } from './types';

interface WorkspaceSession {
  isOpen: boolean;
  activeItemId: string | null;
  view: BoardWorkspaceView;
  detailsOnly: boolean;
  topicItemId: string | null;
  agenda: BoardAgendaItem[];
  removedAgenda: Record<string, { entry: BoardAgendaItem; index: number }>;
  hideDrafts: boolean;
  isReordering: boolean;
  isExpanded: boolean;
}

interface ScopedWorkspaceSession {
  boardPath: string;
  session: WorkspaceSession;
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
export function useBoardWorkspace(boardPath: string, enabled: boolean): BoardWorkspaceController {
  const [storedSession, setStoredSession] = useState<ScopedWorkspaceSession>(() => ({
    boardPath,
    session: createSession(),
  }));
  const boardPathRef = useRef(boardPath);
  const sessionPathRef = useRef(boardPath);
  const originRef = useRef<HTMLElement | null>(null);
  const originBoardPathRef = useRef(boardPath);
  const scrollPositionsRef = useRef<ScrollPosition[]>([]);
  boardPathRef.current = boardPath;

  // Read the path tag during render so switching boards cannot expose the prior
  // leaf's agenda, topic, or open state for one frame before an effect runs.
  const session = storedSession.boardPath === boardPath ? storedSession.session : createSession();

  const setSession = useCallback((update: (current: WorkspaceSession) => WorkspaceSession) => {
    setStoredSession((stored) => {
      const path = boardPathRef.current;
      const current = stored.boardPath === path ? stored.session : createSession();
      const next = update(current);
      return stored.boardPath === path && next === current
        ? stored
        : { boardPath: path, session: next };
    });
  }, []);

  useEffect(() => {
    if (sessionPathRef.current === boardPath) return;

    sessionPathRef.current = boardPath;
    if (originBoardPathRef.current !== boardPath) {
      originRef.current = null;
      scrollPositionsRef.current = [];
      originBoardPathRef.current = boardPath;
    }
    setStoredSession((current) => current.boardPath === boardPath
      ? current
      : { boardPath, session: createSession() });
  }, [boardPath]);

  useEffect(() => {
    if (enabled) return;
    setSession((current) => current.isOpen ? { ...current, isOpen: false, detailsOnly: false } : current);
  }, [enabled]);

  const open = useCallback((itemId: string, origin: HTMLElement) => {
    if (!enabled) return;

    originRef.current = origin;
    originBoardPathRef.current = boardPathRef.current;
    scrollPositionsRef.current = captureScrollPositions(origin);
    setSession((current) => ({
      ...current,
      isOpen: true,
      activeItemId: itemId,
      view: 'details',
      detailsOnly: false,
    }));
  }, [enabled]);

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
    if (originBoardPathRef.current !== boardPathRef.current) return;
    const positions = scrollPositionsRef.current;
    const ownerWindow = origin?.ownerDocument.defaultView || window;
    ownerWindow.requestAnimationFrame(() => {
      positions.forEach(({ element, top, left }) => {
        if (!element.isConnected) return;
        element.scrollTop = top;
        element.scrollLeft = left;
      });

      if (origin?.isConnected) origin.focus({ preventScroll: true });
    });
  }, []);

  const openDiscussion = useCallback(() => {
    if (!enabled) return;
    setSession((current) => ({
      ...current,
      isOpen: true,
      view: 'discussion',
      detailsOnly: false,
      topicItemId: current.topicItemId || current.agenda[0]?.itemId || null,
    }));
  }, [enabled]);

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
        ? { ...parked.entry, title, laneTitle }
        : {
            itemId,
            title,
            laneTitle,
            status: 'pending' as const,
            decision: '',
            nextStep: '',
          };
      const agenda = current.agenda.slice();
      const position = parked ? Math.min(parked.index, agenda.length) : agenda.length;
      agenda.splice(position, 0, restored);

      return { ...current, agenda, removedAgenda, topicItemId: itemId };
    });
  }, []);

  const removeFromAgenda = useCallback((itemId: string) => {
    setSession((current) => {
      const index = current.agenda.findIndex((entry) => entry.itemId === itemId);
      if (index < 0) return current;

      const entry = current.agenda[index];
      const agenda = current.agenda.filter((candidate) => candidate.itemId !== itemId);
      const removedAgenda = {
        ...current.removedAgenda,
        [itemId]: { entry, index },
      };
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
      const removedAgenda = parked && (parked.entry.title !== title || parked.entry.laneTitle !== laneTitle)
        ? { ...current.removedAgenda, [itemId]: { ...parked, entry: { ...parked.entry, title, laneTitle } } }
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
      agenda: current.agenda.map((entry) => entry.itemId === itemId ? { ...entry, nextStep } : entry),
    }));
  }, []);

  const moveAgenda = useCallback((itemId: string, delta: -1 | 1) => {
    setSession((current) => {
      const index = current.agenda.findIndex((entry) => entry.itemId === itemId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.agenda.length) return current;

      const agenda = current.agenda.slice();
      [agenda[index], agenda[target]] = [agenda[target], agenda[index]];
      return { ...current, agenda };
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
    removeFromAgenda,
    updateAgendaSnapshot,
    setTopic,
    setAgendaStatus,
    setDecision,
    setNextStep,
    moveAgenda,
    toggleHideDrafts,
    toggleReordering,
    toggleExpanded,
  }), [
    addToAgenda,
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
    setTopic,
    showSummary,
    toggleHideDrafts,
    toggleReordering,
    toggleExpanded,
    updateAgendaSnapshot,
  ]);
}
