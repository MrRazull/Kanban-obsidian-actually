import { createContext } from 'preact/compat';
import { KanbanView } from 'src/KanbanView';
import { StateManager } from 'src/StateManager';
import { IntersectionObserverHandler } from 'src/dnd/managers/ScrollManager';
import { CardFilterState } from 'src/helpers/cardFilters';
import { ResolvedNamedCardView } from 'src/helpers/namedCardViews';
import type { SourceTask } from '../features/taskBindingSource';

import { BoardModifiers } from '../helpers/boardModifiers';
import { Item, Lane, LaneSort } from './types';

export interface KanbanContextProps {
  filePath?: string;
  workflowUi?: boolean;
  openCardDetails?: (itemId: string, origin: HTMLElement) => void;
  stateManager: StateManager;
  boardModifiers: BoardModifiers;
  view: KanbanView;
}

export const KanbanContext = createContext<KanbanContextProps>(null);

export interface SearchContextProps {
  query: string;
  items: Set<Item>;
  lanes: Set<Lane>;
  search: (query: string, immediate?: boolean) => void;
}

export const SearchContext = createContext<SearchContextProps | null>(null);

export interface BulkCardSelectionContextProps {
  active: boolean;
  selectedIds: ReadonlySet<string>;
  toggle: (itemId: string) => void;
}

export const BulkCardSelectionContext = createContext<BulkCardSelectionContextProps | null>(null);

/**
 * B6.4: сохранённые фильтры-пресеты. Влияют только на отображение: файл доски
 * и текст карточек не меняются.
 */
export interface CardFilterContextProps {
  /** Live source for linked cards. Keep the serialised board item untouched. */
  boundRow?: (item: Item) => SourceTask | null | undefined;
  filter: CardFilterState;
  filterIsActive: boolean;
  isActive: boolean;
  /** Теги, которые реально есть на доске — для выпадающего списка. */
  tags: string[];
  totalCards: number;
  visibleCards: number;
  matches: (item: Item) => boolean;
  setFilter: (filter: CardFilterState) => void;
  /** Named views are selected only in component memory and are never written to layout or board settings. */
  namedViews: ResolvedNamedCardView[];
  activeNamedViewId: string | null;
  activeNamedView: ResolvedNamedCardView | null;
  setActiveNamedViewId: (id: string | null) => void;
  /** One row temporarily bypassed by a block-link reveal. */
  revealedItemId: string | null;
}

export const CardFilterContext = createContext<CardFilterContextProps | null>(null);

export const SortContext = createContext<LaneSort | string | null>(null);
export const IntersectionObserverContext = createContext<{
  registerHandler: (el: HTMLElement, handler: IntersectionObserverHandler) => void;
  unregisterHandler: (el: HTMLElement) => void;
} | null>(null);
