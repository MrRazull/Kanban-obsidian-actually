import type { Item } from '../types';

export type BoardWorkspaceView = 'details' | 'discussion' | 'summary';

export type AgendaStatus = 'pending' | 'discussed' | 'deferred';

export interface BoardAgendaItem {
  itemId: string;
  /** Last known title and lane are retained when the parsed card disappears. */
  title: string;
  laneTitle: string;
  status: AgendaStatus;
  decision: string;
  nextStep: string;
  nextStepAsTask?: boolean;
}

export interface BoardWorkspaceItem {
  item: Item;
  laneTitle: string;
}

export interface BoardWorkspaceSource {
  path: string;
  rawMarkdown: string | null;
  sourceLink: string;
}

export type BoardWorkspaceSourceReader = (item: Item) => Promise<BoardWorkspaceSource>;

export interface BoardWorkspaceController {
  readonly boardPath: string;
  readonly enabled: boolean;
  readonly isOpen: boolean;
  /** True only while note-origin details temporarily expose the workspace UI. */
  readonly detailsOnly: boolean;
  readonly activeItemId: string | null;
  readonly view: BoardWorkspaceView;
  readonly topicItemId: string | null;
  readonly agenda: readonly BoardAgendaItem[];
  readonly agendaCount: number;
  readonly discussedCount: number;
  readonly deferredCount: number;
  readonly hideDrafts: boolean;
  readonly isReordering: boolean;
  readonly isExpanded: boolean;
  open(itemId: string, origin: HTMLElement): void;
  openCapturedDetails(itemId: string, detailsOnly: boolean): void;
  close(restoreFocus?: boolean): void;
  openDiscussion(itemId?: string, origin?: HTMLElement): void;
  openDetails(itemId?: string): void;
  showSummary(): void;
  backToDiscussion(): void;
  addToAgenda(itemId: string, title: string, laneTitle: string): void;
  addSelectedToAgendaAndOpenDiscussion(
    items: readonly Pick<BoardAgendaItem, 'itemId' | 'title' | 'laneTitle'>[],
    origin?: HTMLElement
  ): number;
  removeFromAgenda(itemId: string): void;
  updateAgendaSnapshot(itemId: string, title: string, laneTitle: string): void;
  setTopic(itemId: string): void;
  setAgendaStatus(itemId: string, status: AgendaStatus): void;
  setDecision(itemId: string, value: string): void;
  setNextStep(itemId: string, value: string): void;
  setNextStepAsTask(itemId: string, enabled: boolean): void;
  moveAgenda(itemId: string, delta: -1 | 1): void;
  toggleHideDrafts(): void;
  toggleReordering(): void;
  toggleExpanded(): void;
}

export interface BoardWorkspaceProps {
  workspace: BoardWorkspaceController;
  /** All parsed cards, including cards hidden by the current board filters. */
  items: readonly BoardWorkspaceItem[];
  getSource: BoardWorkspaceSourceReader;
  /** Parent reveals the exact parsed item, bypassing filters when needed. */
  onReturnToCard(itemId: string): void;
  onSelectCardsOnBoard(): void;
  capturedContext?: {
    itemId: string;
    detailsOnly: boolean;
    returnToNote?: () => void | Promise<void>;
    createAnother?: () => void | Promise<void>;
  };
  onEndCapturedContext?(): void;
  onCreateAnother?(itemId: string): void | Promise<void>;
}
