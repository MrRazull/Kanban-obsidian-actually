import animateScrollTo from 'animated-scroll-to';
import classcat from 'classcat';
import { Notice, moment } from 'obsidian';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/compat';
import { KanbanView } from 'src/KanbanView';
import type {
  CapturedCardRevealRequest,
  CapturedCardRevealResult,
  CapturedCardRevealStatus,
} from 'src/KanbanView';
import { StateManager } from 'src/StateManager';
import { useIsAnythingDragging } from 'src/dnd/components/DragOverlay';
import { ScrollContainer } from 'src/dnd/components/ScrollContainer';
import { SortPlaceholder } from 'src/dnd/components/SortPlaceholder';
import { Sortable } from 'src/dnd/components/Sortable';
import { createHTMLDndHandlers } from 'src/dnd/managers/DragManager';
import {
  CardFilterState,
  CardFilterStatus,
  collectFilterTags,
  isCardFilterActive,
  matchesCardFilter,
} from 'src/helpers/cardFilters';
import { matchesNamedCardView, resolveNamedCardViews } from 'src/helpers/namedCardViews';
import { findBlockTarget, confirmLocatedCard } from 'src/helpers/cardReveal';
import type { BulkCardAction } from 'src/helpers/bulkCards';
import { collectCancelledSymbols, collectDoneSymbols, getCheckCharKind } from 'src/helpers/taskStatus';
import { getTasksPluginSettings } from 'src/parsers/helpers/inlineMetadata';
import { t } from 'src/lang/helpers';
import { readBoardCardMarkdown } from 'src/parsers/sourceDocument';
import {
  FOCUS_MODE_OPTIONS,
  SWIMLANE_GROUP_BY_OPTIONS,
  normalizeBoardStyle,
} from 'src/settings/w2Settings';

import { DndScope } from '../dnd/components/Scope';
import { getBoardModifiers } from '../helpers/boardModifiers';
import { frontmatterKey } from '../parsers/common';
import { Icon } from './Icon/Icon';
import { Lanes } from './Lane/Lane';
import { LaneForm } from './Lane/LaneForm';
import { FocusMode, computeFocusVisibility, focusBannerText, normalizeFocusMode } from './Lane/laneVisibility';
import { SwimlaneMode, normalizeSwimlaneMode } from './Lane/swimlanes';
import { TableView } from './Table/Table';
import { NamedCardViewsBar } from './NamedCardViews';
import { BulkCardSelectionBar, countHiddenSelectedCardIds } from './BulkCardSelection';
import { BoardColumnNavigation } from './BoardColumnNavigation';
import { BoardWorkspace, useBoardWorkspace } from './BoardWorkspace';
import { getCardTitleParts } from './BoardWorkspace/helpers';
import {
  BulkCardSelectionContext,
  BulkCardSelectionContextProps,
  CardFilterContext,
  CardFilterContextProps,
  KanbanContext,
  SearchContext,
} from './context';
import { baseClassName, c, useSearchValue } from './helpers';
import { DataTypes, Item } from './types';
import { removeBlockId } from '../parsers/helpers/parser';
import { itemBinding } from '../features/taskBindingRef';

const boardScrollTiggers = [DataTypes.Item, DataTypes.Lane];
const boardAccepts = [DataTypes.Lane];

interface ActiveCardReveal {
  blockId?: string;
  itemId: string;
  laneId: string;
  location?: CapturedCardRevealRequest['options']['location'];
  fromWorkspace?: boolean;
  captureRequestId?: number;
  capturedStatus?: Extract<CapturedCardRevealStatus, 'opened' | 'revealed' | 'details-only'>;
}

interface CapturedCardContext extends CapturedCardRevealRequest {
  itemId: string;
  laneId: string;
}

type RevealScrollPosition =
  | { kind: 'element'; element: HTMLElement; left: number; top: number }
  | { kind: 'window'; win: Window; left: number; top: number };

interface RevealRestoreState {
  focusElement: HTMLElement | null;
  scrollPositions: RevealScrollPosition[];
  scrollCaptured: boolean;
}

function captureRevealScrollPositions(
  target: HTMLElement,
  root: HTMLElement,
  win: Window
): RevealScrollPosition[] {
  const elements = new Set<HTMLElement>();
  let current: HTMLElement | null = target;

  while (current) {
    if (current.scrollHeight > current.clientHeight || current.scrollWidth > current.clientWidth) {
      elements.add(current);
    }
    if (current === root) break;
    current = current.parentElement;
  }

  current = root.parentElement;
  while (current) {
    if (current.scrollHeight > current.clientHeight || current.scrollWidth > current.clientWidth) {
      elements.add(current);
    }
    current = current.parentElement;
  }

  return [
    ...Array.from(elements, (element) => ({
      kind: 'element' as const,
      element,
      left: element.scrollLeft,
      top: element.scrollTop,
    })),
    { kind: 'window' as const, win, left: win.scrollX, top: win.scrollY },
  ];
}

function restoreRevealScrollPositions(positions: RevealScrollPosition[]) {
  positions.forEach((position) => {
    if (position.kind === 'window') {
      position.win.scrollTo(position.left, position.top);
    } else if (position.element.isConnected) {
      position.element.scrollTo(position.left, position.top);
    }
  });
}

function findRevealElement(root: HTMLElement, reveal: ActiveCardReveal): HTMLElement | null {
  const blockId = reveal.blockId;
  if (blockId && !reveal.fromWorkspace) {
    return Array.from(root.querySelectorAll<HTMLElement>('[data-card-block-id]'))
      .find((element) => element.dataset.cardBlockId === blockId) || null;
  }
  return Array.from(root.querySelectorAll<HTMLElement>('[data-item-id]'))
    .find((element) => element.dataset.itemId === reveal.itemId) || null;
}

interface KanbanProps {
  stateManager: StateManager;
  view: KanbanView;
}

function getCSSClass(frontmatter: Record<string, any>): string[] {
  const classes = [];
  if (Array.isArray(frontmatter.cssclass)) {
    classes.push(...frontmatter.cssclass);
  } else if (typeof frontmatter.cssclass === 'string') {
    classes.push(frontmatter.cssclass);
  }
  if (Array.isArray(frontmatter.cssclasses)) {
    classes.push(...frontmatter.cssclasses);
  } else if (typeof frontmatter.cssclasses === 'string') {
    classes.push(frontmatter.cssclasses);
  }

  return classes;
}

function getAgendaTitleLine(item: Item): string {
  const title = removeBlockId(getCardTitleParts(item.data.title).title).trim();
  return title || removeBlockId(item.data.titleRaw.split(/\r?\n/, 1)[0]).trim();
}

export const Kanban = ({ view, stateManager }: KanbanProps) => {
  const boardData = stateManager.useState();
  const isAnythingDragging = useIsAnythingDragging();
  const filePath = stateManager.file.path;
  const configuredFocusMode = normalizeFocusMode(stateManager.useSetting('focus-mode'));
  const configuredSwimlaneMode = normalizeSwimlaneMode(stateManager.useSetting('swimlane-group-by'));
  const boardStyle = normalizeBoardStyle(stateManager.useSetting('board-style'));
  const workflowUi = stateManager.useSetting('board-workflow-ui') === true;
  const workspace = useBoardWorkspace(view, view.file, filePath, workflowUi);
  const discussionToggleRef = useRef<HTMLButtonElement>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const boardScrollRootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState<string>('');
  const [isSearching, setIsSearching] = useState<boolean>(false);

  const [isLaneFormVisible, setIsLaneFormVisible] = useState<boolean>(
    boardData?.children.length === 0
  );

  // W2: фокус-режим. Всё, что здесь хранится, — только в памяти компонента:
  // ни в `data.json`, ни в файл доски не пишется (D31, D41).
  const [focusExpandedIds, setFocusExpandedIds] = useState<string[]>([]);
  const [focusShowAll, setFocusShowAll] = useState(false);
  const [activeFocusMode, setActiveFocusMode] = useState<FocusMode>(configuredFocusMode);
  const [activeSwimlaneMode, setActiveSwimlaneMode] = useState<SwimlaneMode>(configuredSwimlaneMode);
  const [activeNamedViewId, setActiveNamedViewId] = useState<string | null>(null);
  const [pendingRevealBlockId, setPendingRevealBlockId] = useState<string | null>(null);
  const [activeReveal, setActiveReveal] = useState<ActiveCardReveal | null>(null);
  const [bulkSelectionMode, setBulkSelectionMode] = useState(false);
  const [selectedCardIds, setSelectedCardIds] = useState<Set<string>>(() => new Set());
  const [hiddenSelectedCount, setHiddenSelectedCount] = useState(0);
  const [bulkActionBusy, setBulkActionBusy] = useState(false);
  const [pendingCapturedReveal, setPendingCapturedReveal] = useState<CapturedCardRevealRequest | null>(null);
  const [capturedCardContext, setCapturedCardContext] = useState<CapturedCardContext | null>(null);
  const bulkActionSequenceRef = useRef(0);
  const bulkActionInProgressRef = useRef(false);
  const currentFilePathRef = useRef(filePath);
  currentFilePathRef.current = filePath;
  const capturedCardContextRef = useRef(capturedCardContext);
  capturedCardContextRef.current = capturedCardContext;
  const revealRestoreRef = useRef<RevealRestoreState | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const revealHighlightRef = useRef<HTMLElement | null>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const viewToggleRef = useRef<HTMLButtonElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const [viewOptionsOpen, setViewOptionsOpen] = useState(false);
  const bindings = view.plugin.taskBindings?.store;
  const [bindingRevision, refreshBoundCards] = useState(0);
  useEffect(() => {
    if (!boardData || !bindings) return;
    const release: (() => void)[] = [];
    for (const lane of boardData.children) {
      for (const item of lane.children) {
        if (!item.data.taskBinding) continue;
        const ref = itemBinding(item);
        // Keep filtered-out sources observed too, so that a later edit can reveal them.
        if (ref) release.push(bindings.watch(ref, () => undefined));
      }
    }
    if (!release.length) return;
    release.push(bindings.observeBoard(filePath, () => refreshBoundCards(n => n + 1)));
    return () => { for (const dispose of release) dispose(); };
  }, [bindings, filePath, boardData]);
  const boundRow = useCallback((item: Item) => {
    const ref = itemBinding(item);
    return ref ? bindings?.current(ref) : undefined;
  }, [bindings, bindingRevision]);
  const boundText = useCallback((item: Item) => boundRow(item)?.title, [boundRow]);

  const dateColors = stateManager.useSetting('date-colors');
  const tagColors = stateManager.useSetting('tag-colors');
  const pinnedLaneNames = stateManager.useSetting('focus-mode-manual-list');
  const boardView = view.useViewState(frontmatterKey);
  const laneCollapseState = view.useViewState('list-collapse') || [];

  // A new view starts from its configured global/board values. Toolbar changes
  // are component memory only and are never written to the board or layout.
  useEffect(() => {
    setActiveFocusMode(configuredFocusMode);
    setActiveSwimlaneMode(configuredSwimlaneMode);
    setFocusExpandedIds([]);
    setFocusShowAll(false);
  }, [stateManager, filePath, configuredFocusMode, configuredSwimlaneMode]);

  useEffect(() => {
    setActiveNamedViewId(null);
    setViewOptionsOpen(false);
  }, [stateManager, filePath]);

  useEffect(() => {
    bulkActionSequenceRef.current += 1;
    bulkActionInProgressRef.current = false;
    setBulkSelectionMode(false);
    setSelectedCardIds(new Set());
    setHiddenSelectedCount(0);
    setBulkActionBusy(false);
  }, [stateManager, filePath]);

  const toggleSelectedCard = useCallback((itemId: string) => {
    setSelectedCardIds((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }, []);

  const clearSelectedCards = useCallback(() => {
    setSelectedCardIds(new Set());
    setHiddenSelectedCount(0);
  }, []);

  const changeBulkSelectionMode = useCallback((active: boolean) => {
    setBulkSelectionMode(active);
    if (!active) {
      setSelectedCardIds(new Set());
      setHiddenSelectedCount(0);
    }
  }, []);

  const selectCardsOnBoard = () => {
    workspace.close(false);
    changeBulkSelectionMode(true);
    view.containerEl.ownerDocument.defaultView?.requestAnimationFrame(() => {
      const firstCard = view.containerEl.querySelector<HTMLInputElement>('.kanban-w2-bulk-card-checkbox');
      (firstCard || discussionToggleRef.current)?.focus();
    });
  };

  const performBulkAction = useCallback(async (action: BulkCardAction) => {
    if (bulkActionInProgressRef.current || !selectedCardIds.size) return;
    bulkActionInProgressRef.current = true;
    const actionSequence = ++bulkActionSequenceRef.current;
    const actionFilePath = filePath;
    const actionFile = view.file;
    const selectedIds = Array.from(selectedCardIds);
    setBulkActionBusy(true);
    try {
      const changed = await view.plugin.runtime.bulk(actionFile, selectedIds, action);
      if (
        actionSequence === bulkActionSequenceRef.current &&
        currentFilePathRef.current === actionFilePath &&
        changed
      ) {
        setBulkSelectionMode(false);
        setSelectedCardIds(new Set());
        setHiddenSelectedCount(0);
      }
    } catch (error) {
      if (
        actionSequence === bulkActionSequenceRef.current &&
        currentFilePathRef.current === actionFilePath
      ) {
        new Notice(error instanceof Error ? error.message : t('Something went wrong'));
      }
    } finally {
      if (actionSequence === bulkActionSequenceRef.current) {
        bulkActionInProgressRef.current = false;
        setBulkActionBusy(false);
      }
    }
  }, [filePath, selectedCardIds, view]);

  const selectedAgendaCandidates = useMemo(() => {
    if (!workflowUi || !boardData || selectedCardIds.size === 0) return [];

    const alreadyInAgenda = new Set(workspace.agenda.map((entry) => entry.itemId));
    const candidates: { itemId: string; title: string; laneTitle: string }[] = [];
    boardData.children.forEach((lane) => {
      lane.children.forEach((item) => {
        if (selectedCardIds.has(item.id) && !alreadyInAgenda.has(item.id)) {
          candidates.push({ itemId: item.id, title: getAgendaTitleLine(item), laneTitle: lane.data.title });
        }
      });
    });
    return candidates;
  }, [boardData, selectedCardIds, workflowUi, workspace.agenda]);

  const addSelectedToAgenda = useCallback(() => {
    if (!workflowUi || bulkActionBusy || selectedAgendaCandidates.length === 0) return;

    workspace.addSelectedToAgendaAndOpenDiscussion(selectedAgendaCandidates, discussionToggleRef.current ?? undefined);
    changeBulkSelectionMode(false);
  }, [
    bulkActionBusy,
    changeBulkSelectionMode,
    selectedAgendaCandidates,
    workflowUi,
    workspace.addSelectedToAgendaAndOpenDiscussion,
  ]);

  const onExpandFocusLane = useCallback((laneId: string) => {
    setFocusExpandedIds((prev) => (prev.includes(laneId) ? prev : [...prev, laneId]));
  }, []);

  const closeLaneForm = useCallback(() => {
    if (boardData?.children.length > 0) {
      setIsLaneFormVisible(false);
    }
  }, [boardData?.children.length]);

  useEffect(() => {
    if (boardData?.children.length === 0 && !stateManager.hasError()) {
      setIsLaneFormVisible(true);
    }
  }, [boardData?.children.length, stateManager]);

  const onNewLane = useCallback(() => {
    rootRef.current?.win.setTimeout(() => {
      const board = rootRef.current?.getElementsByClassName(c('board'));

      if (board?.length) {
        animateScrollTo([board[0].scrollWidth, 0], {
          elementToScroll: board[0],
          speed: 300,
          minDuration: 150,
          easing: (x: number) => {
            return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
          },
        });
      }
    });
  }, []);

  useEffect(() => {
    const onSearchHotkey = (data: { commandId: string; data: string }) => {
      if (data.commandId === 'editor:open-search') {
        if (typeof data.data === 'string') {
          setIsSearching(true);
          setSearchQuery(data.data);
          setDebouncedSearchQuery(data.data);
        } else {
          if (searchRef.current) {
            setSearchQuery('');
            setDebouncedSearchQuery('');
            setIsSearching(false);
          } else {
            setIsSearching(true);
          }
        }
      }
    };

    const showLaneForm = () => {
      setIsLaneFormVisible(true);
    };

    view.emitter.on('hotkey', onSearchHotkey);
    view.emitter.on('showLaneForm', showLaneForm);

    return () => {
      view.emitter.off('hotkey', onSearchHotkey);
      view.emitter.off('showLaneForm', showLaneForm);
    };
  }, [view]);

  useEffect(() => {
    const onRevealRequest = (blockId: string) => {
      view.consumePendingBlockReveal();
      if (workspace.detailsOnly) workspace.close(false);
      setPendingCapturedReveal(null);
      setCapturedCardContext(null);
      setActiveReveal(null);
      setPendingRevealBlockId(blockId);
    };

    const onCapturedRevealRequest = () => {
      const request = view.consumePendingCapturedCardReveal();
      if (workspace.detailsOnly && !request?.options.location) workspace.close(false);
      setPendingRevealBlockId(null);
      setActiveReveal(null);
      setCapturedCardContext(null);
      setPendingCapturedReveal(request);
    };

    const onCapturedRevealComplete = (requestId: number, result: CapturedCardRevealResult) => {
      setPendingCapturedReveal((current) => current?.id === requestId ? null : current);
      if (result.status === 'opened' || result.status === 'revealed' || result.status === 'details-only') return;

      const context = capturedCardContextRef.current;
      if (context?.id === requestId) {
        setCapturedCardContext(null);
        if (context.options.detailsOnly) workspace.close(false);
      }
      setActiveReveal((current) => current?.captureRequestId === requestId ? null : current);
    };

    const onClearCardReveals = () => {
      if (workspace.detailsOnly) workspace.close(false);
      setPendingRevealBlockId(null);
      setPendingCapturedReveal(null);
      setCapturedCardContext(null);
      setActiveReveal(null);
    };

    view.emitter.on('reveal-card-block', onRevealRequest);
    view.emitter.on('reveal-captured-card', onCapturedRevealRequest);
    view.emitter.on('captured-card-reveal-complete', onCapturedRevealComplete);
    view.emitter.on('clear-card-reveals', onClearCardReveals);
    const pending = view.consumePendingBlockReveal();
    if (pending) setPendingRevealBlockId(pending);
    const pendingCaptured = view.consumePendingCapturedCardReveal();
    if (pendingCaptured) setPendingCapturedReveal(pendingCaptured);

    return () => {
      view.emitter.off('reveal-card-block', onRevealRequest);
      view.emitter.off('reveal-captured-card', onCapturedRevealRequest);
      view.emitter.off('captured-card-reveal-complete', onCapturedRevealComplete);
      view.emitter.off('clear-card-reveals', onClearCardReveals);
    };
  }, [view, workspace.close, workspace.detailsOnly]);

  useEffect(() => {
    if (!pendingRevealBlockId || !boardData) return;

    const target = findBlockTarget(boardData, pendingRevealBlockId);
    setPendingRevealBlockId(null);

    if (target.status === 'archived') {
      setActiveReveal(null);
      new Notice(t('The linked card is in the archive.'));
      return;
    }
    if (target.status === 'missing') {
      setActiveReveal(null);
      new Notice(t('The linked card was not found.'));
      return;
    }

    if (!revealRestoreRef.current) {
      const win = view.getWindow();
      const activeElement = win.document.activeElement;
      const focusElement =
        activeElement instanceof win.HTMLElement && rootRef.current?.contains(activeElement)
          ? activeElement
          : null;
      revealRestoreRef.current = {
        focusElement,
        scrollPositions: [],
        scrollCaptured: false,
      };
    }

    setActiveReveal({
      blockId: target.blockId,
      itemId: target.itemId,
      laneId: target.laneId,
    });
  }, [pendingRevealBlockId, boardData, view]);

  useEffect(() => {
    if (!pendingCapturedReveal || !boardData) return;
    const request = pendingCapturedReveal;
    if (!view.isCapturedCardRevealPending(request.id)) {
      setPendingCapturedReveal((current) => current?.id === request.id ? null : current);
      return;
    }

    const location = request.options.location;
    if (location && boardData !== stateManager.state) return;
    const located = location && confirmLocatedCard(boardData, filePath, location.target, location.matchCount);
    if (location && !located) {
      view.completeCapturedCardReveal(request.id, { status: 'missing' });
      setActiveReveal(null);
      return;
    }
    const target = located
      ? { status: 'found' as const, itemId: located.itemId, laneId: located.laneId, blockId: request.blockId || undefined }
      : findBlockTarget(boardData, request.blockId);
    if (target.status === 'archived' || target.status === 'missing') {
      view.completeCapturedCardReveal(request.id, { status: target.status });
      setActiveReveal(null);
      new Notice(t(target.status === 'archived' ? 'The linked card is in the archive.' : 'The linked card was not found.'));
      return;
    }

    if (!revealRestoreRef.current) {
      const win = view.getWindow();
      const activeElement = win.document.activeElement;
      const focusElement =
        activeElement instanceof win.HTMLElement && rootRef.current?.contains(activeElement)
          ? activeElement
          : null;
      revealRestoreRef.current = {
        focusElement,
        scrollPositions: [],
        scrollCaptured: false,
      };
    }

    const detailsOnly = request.options.detailsOnly === true;
    const opensDetails = !location && (workflowUi || detailsOnly);
    const capturedStatus: Extract<CapturedCardRevealStatus, 'opened' | 'revealed' | 'details-only'> = detailsOnly
      ? 'details-only'
      : opensDetails
        ? 'opened'
        : 'revealed';

    if (opensDetails) {
      workspace.openCapturedDetails(target.itemId, detailsOnly);
      setCapturedCardContext({ ...request, itemId: target.itemId, laneId: target.laneId });
    } else {
      setCapturedCardContext(null);
    }

    if (!detailsOnly) setActiveReveal({
      blockId: target.blockId,
      itemId: target.itemId,
      laneId: target.laneId,
      location,
      captureRequestId: request.id,
      capturedStatus,
    });
    setPendingCapturedReveal(null);
  }, [pendingCapturedReveal, boardData, view, workflowUi, workspace.openCapturedDetails]);

  useEffect(() => {
    if (!capturedCardContext || workspace.view !== 'details' || !workspace.isOpen ||
        workspace.activeItemId !== capturedCardContext.itemId) return;
    const details = rootRef.current?.querySelector<HTMLElement>('[data-workspace-detail-item]');
    if (details?.dataset.workspaceDetailItem !== capturedCardContext.itemId) return;
    const status = workspace.detailsOnly ? 'details-only' : 'opened';
    view.completeCapturedCardReveal(capturedCardContext.id, { status });
  }, [capturedCardContext, view, workspace.activeItemId, workspace.detailsOnly, workspace.isOpen, workspace.view]);

  useEffect(() => {
    if (!capturedCardContext) return;
    const stillShowingCapturedDetails = workspace.isOpen && workspace.view === 'details' &&
      workspace.activeItemId === capturedCardContext.itemId;
    if (!stillShowingCapturedDetails) setCapturedCardContext(null);
  }, [capturedCardContext, workspace.activeItemId, workspace.isOpen, workspace.view]);

  const workspaceItems = useMemo(() => (workflowUi || workspace.detailsOnly) && boardData
    ? boardData.children.reduce<{ item: Item; laneTitle: string }[]>((items, lane) => {
      for (const item of lane.children) items.push({ item, laneTitle: lane.data.title });
      return items;
    }, [])
    : [], [workflowUi, workspace.detailsOnly, boardData]);

  const getWorkspaceSource = useCallback(async (item: Item) => {
    const file = stateManager.file;
    const markdown = await stateManager.app.vault.read(file);
    const present = stateManager.state?.children.some((lane) => lane.children.some(({ id }) => id === item.id));
    return {
      path: file.path,
      rawMarkdown: present ? readBoardCardMarkdown(stateManager.state, item, markdown) : null,
      sourceLink: stateManager.app.fileManager.generateMarkdownLink(
        file, '', item.data.blockId ? '#^' + item.data.blockId : undefined
      ),
    };
  }, [stateManager]);

  const returnToWorkspaceCard = useCallback((itemId: string) => {
    const lane = stateManager.state?.children.find((entry) => entry.children.some((item) => item.id === itemId));
    if (!lane) {
      new Notice(t('Card no longer available'));
      return;
    }
    setActiveReveal({ itemId, laneId: lane.id, fromWorkspace: true });
  }, [stateManager]);

  const endCapturedContext = useCallback(() => {
    setCapturedCardContext(null);
  }, []);

  const createAnotherFromSource = useCallback(async (itemId: string) => {
    const context = capturedCardContextRef.current?.itemId === itemId
      ? capturedCardContextRef.current
      : null;
    if (context?.options.createAnother) {
      await context.options.createAnother();
      return;
    }

    await view.plugin.runtime.captureFromCardSource(view.file, itemId);
  }, [view]);

  useEffect(() => {
    if (!workflowUi) setActiveReveal((current) => current?.fromWorkspace ? null : current);
  }, [workflowUi]);

  useEffect(() => {
    if (isSearching) {
      searchRef.current?.focus();
    }
  }, [isSearching]);

  useEffect(() => {
    const win = view.getWindow();
    const trimmed = searchQuery.trim();
    let id: number;

    if (trimmed) {
      id = win.setTimeout(() => {
        setDebouncedSearchQuery(trimmed);
      }, 250);
    } else {
      setDebouncedSearchQuery('');
    }

    return () => {
      win.clearTimeout(id);
    };
  }, [searchQuery, view]);

  useEffect(() => {
    const win = view.getWindow();

    if (revealTimerRef.current !== null) {
      win.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }

    if (!activeReveal) {
      revealHighlightRef.current?.classList.remove('kanban-w2-reveal-highlight');
      revealHighlightRef.current = null;

      const restore = revealRestoreRef.current;
      revealRestoreRef.current = null;
      if (restore) {
        restoreRevealScrollPositions(restore.scrollPositions);
        if (restore.focusElement?.isConnected) {
          restore.focusElement.focus({ preventScroll: true });
        }
      }
      return;
    }

    if (activeReveal.location && !confirmLocatedCard(boardData, filePath,
      activeReveal.location.target, activeReveal.location.matchCount)) {
      setActiveReveal(null);
      return;
    }
    let attempts = 0;
    let animationFrame = 0;
    let timeoutId: number | null = null;
    let cancelled = false;

    const showTarget = () => {
      if (cancelled) return;
      const root = rootRef.current;
      const target = root ? findRevealElement(root, activeReveal) : null;
      if (!root || !target) {
        attempts += 1;
        if (attempts < 12) {
          animationFrame = win.requestAnimationFrame(showTarget);
          return;
        }

        if (activeReveal.capturedStatus === 'opened') return;
        if (activeReveal.captureRequestId !== undefined) {
          view.completeCapturedCardReveal(activeReveal.captureRequestId, { status: 'timeout' });
        }
        new Notice(t(activeReveal.fromWorkspace ? 'Card no longer available' : 'The linked card could not be shown.'));
        setActiveReveal((current) => current === activeReveal ? null : current);
        return;
      }

      const restore = revealRestoreRef.current || {
        focusElement: null,
        scrollPositions: [],
        scrollCaptured: false,
      };
      if (!restore.scrollCaptured) {
        restore.scrollPositions = captureRevealScrollPositions(target, root, win);
        restore.scrollCaptured = true;
        revealRestoreRef.current = restore;
      }

      if (revealHighlightRef.current && revealHighlightRef.current !== target) {
        revealHighlightRef.current.classList.remove('kanban-w2-reveal-highlight');
      }

      target.scrollIntoView({
        behavior: win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      });
      if (activeReveal.capturedStatus !== 'opened') target.focus({ preventScroll: true });
      target.classList.add('kanban-w2-reveal-highlight');
      revealHighlightRef.current = target;

      if (activeReveal.captureRequestId !== undefined && activeReveal.capturedStatus === 'revealed') {
        view.completeCapturedCardReveal(activeReveal.captureRequestId, { status: 'revealed' });
      }

      timeoutId = win.setTimeout(() => {
        setActiveReveal((current) => current === activeReveal ? null : current);
      }, 8000);
      revealTimerRef.current = timeoutId;
    };

    animationFrame = win.requestAnimationFrame(showTarget);

    return () => {
      cancelled = true;
      win.cancelAnimationFrame(animationFrame);
      if (timeoutId !== null) win.clearTimeout(timeoutId);
      if (revealTimerRef.current === timeoutId) revealTimerRef.current = null;
    };
  }, [activeReveal, boardData, boardView, view]);

  // K08: политика лимита архива живёт в appendAndLimitArchive и применяется в
  // момент архивирования. Отдельная «тихая» подрезка при каждом рендере доски
  // удалена: она конкурировала с добавлением пакета и могла удалить только что
  // архивированную карточку без явного действия пользователя.

  const boardModifiers = useMemo(() => {
    return getBoardModifiers(view, stateManager);
  }, [stateManager, view]);

  const kanbanContext = useMemo(() => {
    return {
      view,
      stateManager,
      boardModifiers,
      filePath,
      workflowUi,
      openCardDetails: workflowUi ? workspace.open : undefined,
    };
  }, [view, stateManager, boardModifiers, filePath, dateColors, tagColors, workflowUi, workspace.open]);

  const html5DragHandlers = createHTMLDndHandlers(stateManager);

  if (boardData === null || boardData === undefined)
    return (
      <div className={c('loading')}>
        <div className="sk-pulse"></div>
      </div>
    );

  if (boardData.data.errors.length > 0) {
    return (
      <div>
        <div>Error:</div>
        {boardData.data.errors.map((e, i) => {
          return (
            <div key={i}>
              <div>{e.description}</div>
              <pre>{e.stack}</pre>
            </div>
          );
        })}
      </div>
    );
  }

  const axis = boardView === 'list' ? 'vertical' : 'horizontal';

  // W2: какие колонки показывать/сворачивать. Считается только из данных доски
  // и памяти компонента — файл доски не читается и не пишется (D31, D41).
  const focusVisibility = useMemo(
    () => {
      if (activeFocusMode === 'off') {
        return computeFocusVisibility(
          boardData.children.map(({ id }) => ({ id, cards: [] })),
          activeFocusMode
        );
      }

      const taskSettings = getTasksPluginSettings(stateManager.app)?.statusSettings ?? null;
      const done = collectDoneSymbols(taskSettings);
      const cancelled = collectCancelledSymbols(taskSettings);
      const pinnedNames = new Set(Array.isArray(pinnedLaneNames) ? pinnedLaneNames.map(name => name.trim().toLocaleLowerCase()) : []);
      const pinnedIds = boardData.children.filter(lane => pinnedNames.has(lane.data.title.trim().toLocaleLowerCase())).map(lane => lane.id);
      return computeFocusVisibility(
        boardData.children.map((lane) => ({
          id: lane.id,
          cards: lane.children.map((item) => {
            const checkChar = item.data.taskBinding ? boundRow(item)?.status ?? ' ' : item.data.checkChar;
            return {
              checked: item.data.checked,
              checkChar,
              completed: getCheckCharKind(checkChar, done, cancelled) !== 'open',
            };
          }),
        })),
        activeFocusMode,
        [...focusExpandedIds, ...pinnedIds, ...(activeReveal ? [activeReveal.laneId] : [])],
        focusShowAll
      );
    },
    [boardData, activeFocusMode, focusExpandedIds, focusShowAll, pinnedLaneNames, activeReveal?.laneId, stateManager, boundRow]
  );

  // ---------- B6.4: сохранённые фильтры-пресеты ----------
  const [cardFilter, setCardFilter] = useState<CardFilterState>(() => view.getCardFilter());

  const namedViews = useMemo(
    () => resolveNamedCardViews(
      view.plugin.settings['kanban-saved-views'],
      boardData?.data?.settings?.['kanban-saved-views']
    ),
    [boardData, stateManager, view]
  );

  useEffect(() => {
    const handler = (next: CardFilterState) => setCardFilter(next);

    view.emitter.on('card-filter', handler);

    return () => {
      view.emitter.off('card-filter', handler);
    };
  }, [view]);

  const cardFilterValue = useMemo<CardFilterContextProps>(() => {
    const tasksSettings = getTasksPluginSettings(stateManager.app)?.statusSettings ?? null;
    const doneSymbols = collectDoneSymbols(tasksSettings);
    const cancelledSymbols = collectCancelledSymbols(tasksSettings);
    const todayISO = moment().format('YYYY-MM-DD');

    const toCard = (item: Item) => {
      const source = item.data.taskBinding && boundRow(item);
      return {
        dateISO: source ? /📅\s*(\d{4}-\d{2}-\d{2})/.exec(source.title)?.[1] || null :
          item.data.metadata.date?.format('YYYY-MM-DD') || null,
        tags: source ? source.title.match(/#[\p{L}\p{M}\d_/-]+/gu) || [] : item.data.metadata.tags,
        status: getCheckCharKind(source ? source.status : item.data.checkChar, doneSymbols, cancelledSymbols),
      };
    };

    const filterIsActive = isCardFilterActive(cardFilter);
    const activeNamedView = activeNamedViewId
      ? namedViews.find((candidate) => candidate.id === activeNamedViewId) || null
      : null;
    const activeNamedViewDefinition = activeNamedView?.valid ? activeNamedView.definition : null;
    const isActive = filterIsActive || activeNamedViewId !== null;
    const matches = (item: Item) => {
      if (!isActive) return true;
      if (activeNamedViewId !== null && !activeNamedViewDefinition) return false;
      const card = toCard(item);
      return (
        (!filterIsActive || matchesCardFilter(cardFilter, card, todayISO)) &&
        (activeNamedViewId === null || matchesNamedCardView(activeNamedViewDefinition, card, todayISO))
      );
    };
    let visibleCards = 0, totalCards = 0;
    const tagged: Array<{tags?: string[]}> = [];
    for (const lane of boardData.children) {
      totalCards += lane.children.length;
      for (const item of lane.children) {
        const info = item.data.taskBinding ? toCard(item) : item.data.metadata;
        if (info.tags?.length) tagged.push(info);
        if (isActive && matches(item)) visibleCards++;
      }
    }
    if (!isActive) visibleCards = totalCards;

    return {
      boundRow,
      filter: cardFilter,
      filterIsActive,
      isActive,
      tags: collectFilterTags(tagged),
      totalCards,
      visibleCards,
      matches,
      setFilter: (next: CardFilterState) => view.setCardFilter(next),
      namedViews,
      activeNamedViewId,
      activeNamedView,
      setActiveNamedViewId,
      revealedItemId: activeReveal?.itemId || null,
    };
  }, [boardData, cardFilter, activeNamedViewId, namedViews, activeReveal?.itemId, stateManager, view, boundRow]);

  const searchValue = useSearchValue(
    boardData,
    debouncedSearchQuery,
    setSearchQuery,
    setDebouncedSearchQuery,
    setIsSearching,
    boundText
  );

  const bulkSelectionContextValue = useMemo<BulkCardSelectionContextProps>(() => ({
    active: bulkSelectionMode,
    selectedIds: selectedCardIds,
    toggle: toggleSelectedCard,
  }), [bulkSelectionMode, selectedCardIds, toggleSelectedCard]);

  useEffect(() => {
    if (!selectedCardIds.size) {
      setHiddenSelectedCount(0);
      return;
    }
    const root = rootRef.current;
    const visibleIds = new Set(
      Array.from(root?.querySelectorAll<HTMLElement>('[data-item-id]') || [])
        .map((element) => element.dataset.itemId)
        .filter((itemId): itemId is string => !!itemId)
    );
    const nextHidden = countHiddenSelectedCardIds(selectedCardIds, visibleIds);
    setHiddenSelectedCount((current) => current === nextHidden ? current : nextHidden);
  }, [
    selectedCardIds,
    boardData,
    boardView,
    laneCollapseState,
    activeNamedViewId,
    activeFocusMode,
    focusExpandedIds,
    focusShowAll,
    activeSwimlaneMode,
    searchValue,
    cardFilterValue,
    activeReveal,
  ]);

  const compact = boardStyle !== 'classic' || workflowUi;
  const showWorkspace = workflowUi || workspace.detailsOnly;
  const temporarilyShowBoard = !!activeReveal?.location && (workspace.detailsOnly || workspace.view !== 'details');
  const workspaceSessionOpen = !temporarilyShowBoard && workflowUi && workspace.isOpen && workspace.view !== 'details';
  const filterBar = boardView !== 'table' && <CardFilterBar />;
  const displayBar = boardView !== 'table' && (
    <BoardViewModeBar
      focusMode={activeFocusMode}
      swimlaneMode={activeSwimlaneMode}
      onFocusModeChange={(mode) => {
        setActiveFocusMode(mode);
        setFocusExpandedIds([]);
        setFocusShowAll(false);
      }}
      onSwimlaneModeChange={setActiveSwimlaneMode}
    />
  );
  const namedViewsBar = <NamedCardViewsBar view={view} stateManager={stateManager} />;
  const hasCustomDisplay = activeNamedViewId !== null ||
    (boardView !== 'table' && (activeFocusMode !== 'off' || activeSwimlaneMode !== 'none'));
  const closeBoardSearch = () => {
    setSearchQuery('');
    setDebouncedSearchQuery('');
    setIsSearching(false);
    searchToggleRef.current?.focus();
  };
  const optionsId = 'kanban-options-' + view.id;
  const closeOptions = () => {
    setViewOptionsOpen(false);
    viewToggleRef.current?.focus();
  };
  const boardContent = boardView === 'table' ? (
    <TableView boardData={boardData} stateManager={stateManager} />
  ) : (
    <ScrollContainer
      id={view.id}
      className={classcat([
        c('board'),
        {
          [c('horizontal')]: boardView !== 'list',
          [c('vertical')]: boardView === 'list',
          'is-adding-lane': isLaneFormVisible,
        },
      ])}
      triggerTypes={boardScrollTiggers}
    >
      <div>
        <Sortable axis={axis}>
          <Lanes
            lanes={boardData.children}
            collapseDir={axis}
            focusVisibility={focusVisibility}
            swimlaneMode={activeSwimlaneMode}
            onExpandFocusLane={onExpandFocusLane}
            revealedItemId={activeReveal?.itemId}
          />
          <SortPlaceholder
            accepts={boardAccepts}
            className={c('lane-placeholder')}
            index={boardData.children.length}
          />
        </Sortable>
      </div>
    </ScrollContainer>
  );

  return (
    <DndScope id={view.id}>
      <KanbanContext.Provider value={kanbanContext}>
        <CardFilterContext.Provider value={cardFilterValue}>
          <SearchContext.Provider value={searchValue}>
            <BulkCardSelectionContext.Provider value={bulkSelectionContextValue}>
          <div
            ref={rootRef}
            className={classcat([
              baseClassName,
              {
                'something-is-dragging': isAnythingDragging,
                [`kanban-plugin--board-style-${boardStyle}`]: boardStyle !== 'classic',
                'kanban-plugin--workflow-ui': showWorkspace,
              },
              ...getCSSClass(boardData.data.frontmatter),
            ])}
            {...html5DragHandlers}
          >
            {(isLaneFormVisible || boardData.children.length === 0) && (
              <LaneForm onNewLane={onNewLane} closeLaneForm={closeLaneForm} />
            )}
            <div className={c('board-controls')} role="group" aria-label={t('Board controls')} hidden={workspaceSessionOpen}>
              <div className={c('board-tools')}>
                {filterBar}
                <button type="button" ref={searchToggleRef} aria-expanded={isSearching}
                  aria-label={t('Search this board')} className={c('find-cards')}
                  onClick={() => isSearching ? closeBoardSearch() : setIsSearching(true)}>
                  <Icon name="lucide-search" /><span>{t('Find cards')}</span>
                </button>
                <button type="button" ref={viewToggleRef} aria-expanded={viewOptionsOpen}
                  aria-controls={optionsId} className={c('display-options')}
                  data-custom={hasCustomDisplay ? 'true' : undefined}
                  onClick={(event) => {
                    if (viewOptionsOpen) return closeOptions();
                    setViewOptionsOpen(true);
                    if (event.detail === 0) view.getWindow().requestAnimationFrame(() =>
                      optionsRef.current?.querySelector<HTMLElement>('select,button')?.focus()
                    );
                  }}>
                  <Icon name="lucide-sliders-horizontal" />
                  <span>{activeNamedViewId ? cardFilterValue.activeNamedView?.name || t('Unavailable') : t('View')}</span>
                  <Icon name={viewOptionsOpen ? 'lucide-chevron-up' : 'lucide-chevron-down'} />
                </button>
                {hasCustomDisplay && (
                  <button type="button" aria-label={t('Clear display settings')} title={t('Clear display settings')}
                    className={c('clear-display')} onClick={() => {
                      setActiveNamedViewId(null);
                      if (boardView !== 'table') {
                        setActiveFocusMode('off');
                        setActiveSwimlaneMode('none');
                        setFocusExpandedIds([]);
                        setFocusShowAll(false);
                      }
                      viewToggleRef.current?.focus();
                    }}>
                    <Icon name="lucide-rotate-ccw" />
                  </button>
                )}
              </div>
              <div className={c('board-actions')} data-selecting={bulkSelectionMode ? 'true' : undefined}>
              <BulkCardSelectionBar
                compact={compact}
                active={bulkSelectionMode}
                selectedCount={selectedCardIds.size}
                hiddenSelectedCount={hiddenSelectedCount}
                lanes={boardData.children}
                busy={bulkActionBusy}
                canAddToAgenda={workflowUi && selectedAgendaCandidates.length > 0}
                onModeChange={changeBulkSelectionMode}
                onClear={clearSelectedCards}
                onAction={(action) => { void performBulkAction(action); }}
                onAddToAgenda={addSelectedToAgenda}
              />
              {workflowUi && (
                <button
                  type="button"
                  ref={discussionToggleRef}
                  data-workspace-discussion-toggle
                  className={c('workspace-discussion-toggle')}
                  aria-pressed={workspace.isOpen && workspace.view === 'discussion'}
                  onClick={(event) => workspace.openDiscussion(undefined, event.currentTarget)}
                >
                  <Icon name="lucide-messages-square" />
                  {t(workspace.agendaCount && !workspace.isOpen ? 'Continue discussion' : 'Discussion')}
                  {workspace.agendaCount > 0 && <span className={c('workspace-agenda-count')}>{workspace.agendaCount}</span>}
                </button>
              )}
              </div>
              {isSearching && (
                <div className={c('search-wrapper')} role="search">
                  <Icon name="lucide-search" />
                  <input ref={searchRef} value={searchQuery}
                    onChange={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape' || e.isComposing) return;
                      e.preventDefault();
                      e.stopPropagation();
                      closeBoardSearch();
                    }}
                    type="text" className={c('filter-input')}
                    aria-label={t('Search this board')} placeholder={t('Search this board')} />
                  <button type="button" className={c('search-cancel-button')}
                    onClick={closeBoardSearch} aria-label={t('Close search')}>
                    <Icon name="lucide-x" />
                  </button>
                </div>
              )}
              <div id={optionsId} ref={optionsRef} hidden={!viewOptionsOpen}
                className={c('view-settings')} role="group" aria-label={t('Board display')}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
                  event.preventDefault();
                  event.stopPropagation();
                  closeOptions();
                }}>
                {displayBar}
                {namedViewsBar}
                <button type="button" className={c('close-view')} onClick={closeOptions}
                  aria-label={t('Close view settings')}><Icon name="lucide-x" /></button>
              </div>
            </div>
            {activeReveal && !workspaceSessionOpen && (
              <div className="kanban-w2-reveal-banner" role="status">
                <span>{t(activeReveal.fromWorkspace ? 'Showing agenda card temporarily' : 'Showing linked card temporarily')}</span>
                <button type="button" onClick={() => setActiveReveal(null)}>
                  {t('Finish temporary reveal')}
                </button>
              </div>
            )}
            {focusVisibility.banner && !workspaceSessionOpen && (
              <div className="kanban-w2-focus-banner">
                <span>{focusBannerText(focusVisibility, t('Shown {shown} of {total} lanes'))}</span>
                {focusVisibility.hiddenCount > 0 && (
                  <button
                    type="button"
                    className="kanban-w2-focus-show-all"
                    onClick={() => setFocusShowAll(true)}
                  >
                    {t('Show all lanes')}
                  </button>
                )}
                {focusShowAll && (
                  <button
                    type="button"
                    className="kanban-w2-focus-hide-empty"
                    onClick={() => {
                      setFocusShowAll(false);
                      setFocusExpandedIds([]);
                    }}
                  >
                    {t('Hide inactive lanes')}
                  </button>
                )}
              </div>
            )}
            {showWorkspace ? (
              <div className={classcat([
                c('workspace-layout'),
                {
                  [c('workspace-open')]: workspace.isOpen && !temporarilyShowBoard,
                  [c('workspace-session-open')]: workspaceSessionOpen,
                },
              ])}>
                <div className={c('workspace-board')} ref={boardScrollRootRef}>
                  {boardView !== 'table' && boardView !== 'list' && (
                    <BoardColumnNavigation scrollRootRef={boardScrollRootRef} />
                  )}
                  {boardContent}
                </div>
                <BoardWorkspace
                  workspace={temporarilyShowBoard ? { ...workspace, isOpen: false } : workspace}
                  items={workspaceItems}
                  getSource={getWorkspaceSource}
                  onReturnToCard={returnToWorkspaceCard}
                  onSelectCardsOnBoard={selectCardsOnBoard}
                  capturedContext={capturedCardContext ? {
                    itemId: capturedCardContext.itemId,
                    detailsOnly: capturedCardContext.options.detailsOnly === true,
                    returnToNote: capturedCardContext.options.returnToNote,
                    createAnother: capturedCardContext.options.createAnother,
                  } : undefined}
                  onEndCapturedContext={endCapturedContext}
                  onCreateAnother={createAnotherFromSource}
                />
              </div>
            ) : boardContent}
          </div>
            </BulkCardSelectionContext.Provider>
          </SearchContext.Provider>
        </CardFilterContext.Provider>
      </KanbanContext.Provider>
    </DndScope>
  );
};

export interface BoardViewModeBarProps {
  compact?: boolean;
  focusMode: FocusMode;
  swimlaneMode: SwimlaneMode;
  onFocusModeChange: (mode: FocusMode) => void;
  onSwimlaneModeChange: (mode: SwimlaneMode) => void;
}

/** Transient per-view controls; durable defaults remain in the Settings panel. */
export const BoardViewModeBar = ({
  focusMode,
  swimlaneMode,
  onFocusModeChange,
  onSwimlaneModeChange,
}: BoardViewModeBarProps) => (
  <div className={c('card-filters')} role="group" aria-label={t('Board display')}>
    <label>{t('Column visibility')}
    <select
      className={c('card-filter-preset')}
      aria-label={t('Focus mode')}
      value={focusMode}
      onChange={(e) => onFocusModeChange(normalizeFocusMode((e.target as HTMLSelectElement).value))}
    >
      {FOCUS_MODE_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>{option.value === 'off' ? t('All columns') : t(option.labelKey)}</option>
      ))}
    </select>
    </label>
    <label>{t('Grouping')}
    <select
      className={c('card-filter-value')}
      aria-label={t('Group cards within a lane')}
      value={swimlaneMode}
      onChange={(e) => onSwimlaneModeChange(normalizeSwimlaneMode((e.target as HTMLSelectElement).value))}
    >
      {SWIMLANE_GROUP_BY_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>{t(option.labelKey)}</option>
      ))}
    </select>
    </label>
  </div>
);

/**
 * B6.4: панель сохранённых фильтров. Обычные `<select>` — их можно пройти
 * клавиатурой и прочитать скринридером, и они не создают скрытых действий.
 */
const CardFilterBar = () => {
  const cardFilter = useContext(CardFilterContext);

  if (!cardFilter) return null;

  const { filter, tags, filterIsActive, totalCards, visibleCards, setFilter } = cardFilter;

  const onPresetChange = (preset: string) => {
    switch (preset) {
      case 'today':
      case 'overdue':
        setFilter({ preset });
        return;
      case 'tag':
        setFilter({ preset: 'tag', tag: filter.tag || tags[0] });
        return;
      case 'status':
        setFilter({ preset: 'status', status: filter.status || 'open' });
        return;
      default:
        setFilter({ preset: 'none' });
    }
  };

  return (
    <div className={c('card-filters')} role="group" aria-label={t('Card filters')}>
      <label className={c('filter-choice')}>
      <Icon name="lucide-list-filter" />
      <select
        className={c('card-filter-preset')}
        aria-label={t('Card filter')}
        value={filter.preset}
        onChange={(e) => onPresetChange((e.target as HTMLSelectElement).value)}
      >
        <option value="none">{t('All cards')}</option>
        <option value="today">{t('Today')}</option>
        <option value="overdue">{t('Overdue')}</option>
        <option value="tag">{t('Tag')}</option>
        <option value="status">{t('Status')}</option>
      </select>
      <Icon name="lucide-chevron-down" />
      </label>

      {filter.preset === 'tag' && (
        <select
          className={c('card-filter-value')}
          aria-label={t('Filter by tag')}
          value={filter.tag || ''}
          onChange={(e) =>
            setFilter({ preset: 'tag', tag: (e.target as HTMLSelectElement).value || undefined })
          }
        >
          <option value="">{t('Choose tag')}</option>
          {tags.map((tag) => (
            <option key={tag} value={tag}>
              {'#' + tag}
            </option>
          ))}
        </select>
      )}

      {filter.preset === 'status' && (
        <select
          className={c('card-filter-value')}
          aria-label={t('Filter by status')}
          value={filter.status || 'open'}
          onChange={(e) =>
            setFilter({
              preset: 'status',
              status: (e.target as HTMLSelectElement).value as CardFilterStatus,
            })
          }
        >
          <option value="open">{t('Open')}</option>
          <option value="done">{t('Done')}</option>
          <option value="cancelled">{t('Cancelled')}</option>
        </select>
      )}

      {filterIsActive && (
        <>
          <span className={c('card-filter-count')} aria-live="polite">
            {`${visibleCards}/${totalCards}`}
          </span>
          <button
            className={`${c('card-filter-reset')} clickable-icon`}
            aria-label={t('Clear filter')}
            type="button"
            onClick={(event) => {
              event.currentTarget.closest('.kanban-plugin__card-filters')
                ?.querySelector<HTMLSelectElement>('select')?.focus();
              setFilter({ preset: 'none' });
            }}
          >
            <Icon name="lucide-x" />
          </button>
        </>
      )}
    </div>
  );
};
