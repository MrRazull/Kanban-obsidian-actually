import animateScrollTo from 'animated-scroll-to';
import classcat from 'classcat';
import { moment } from 'obsidian';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/compat';
import { KanbanView } from 'src/KanbanView';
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
import { collectCancelledSymbols, collectDoneSymbols, getCheckCharKind } from 'src/helpers/taskStatus';
import { t } from 'src/lang/helpers';

import { DndScope } from '../dnd/components/Scope';
import { getBoardModifiers } from '../helpers/boardModifiers';
import { frontmatterKey } from '../parsers/common';
import { Icon } from './Icon/Icon';
import { Lanes } from './Lane/Lane';
import { LaneForm } from './Lane/LaneForm';
import { TableView } from './Table/Table';
import { CardFilterContext, CardFilterContextProps, KanbanContext, SearchContext } from './context';
import { baseClassName, c, useSearchValue } from './helpers';
import { DataTypes, Item } from './types';

const boardScrollTiggers = [DataTypes.Item, DataTypes.Lane];
const boardAccepts = [DataTypes.Lane];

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

export const Kanban = ({ view, stateManager }: KanbanProps) => {
  const boardData = stateManager.useState();
  const isAnythingDragging = useIsAnythingDragging();

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState<string>('');
  const [isSearching, setIsSearching] = useState<boolean>(false);

  const [isLaneFormVisible, setIsLaneFormVisible] = useState<boolean>(
    boardData?.children.length === 0
  );

  const filePath = stateManager.file.path;
  const dateColors = stateManager.useSetting('date-colors');
  const tagColors = stateManager.useSetting('tag-colors');
  const boardView = view.useViewState(frontmatterKey);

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
          setIsSearching((val) => !val);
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
    };
  }, [view, stateManager, boardModifiers, filePath, dateColors, tagColors]);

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

  // ---------- B6.4: сохранённые фильтры-пресеты ----------
  const [cardFilter, setCardFilter] = useState<CardFilterState>(() => view.getCardFilter());

  useEffect(() => {
    const handler = (next: CardFilterState) => setCardFilter(next);

    view.emitter.on('card-filter', handler);

    return () => {
      view.emitter.off('card-filter', handler);
    };
  }, [view]);

  const cardFilterValue = useMemo<CardFilterContextProps>(() => {
    const tasksSettings =
      (stateManager.app as any)?.plugins?.plugins?.['obsidian-tasks-plugin']?.settings
        ?.statusSettings ?? null;
    const doneSymbols = collectDoneSymbols(tasksSettings);
    const cancelledSymbols = collectCancelledSymbols(tasksSettings);
    const todayISO = moment().format('YYYY-MM-DD');

    const cards: Item[] = boardData
      ? boardData.children.reduce<Item[]>((all, lane) => all.concat(lane.children), [])
      : [];

    const toCard = (item: Item) => ({
      dateISO: item.data.metadata.date ? item.data.metadata.date.format('YYYY-MM-DD') : null,
      tags: item.data.metadata.tags,
      status: getCheckCharKind(item.data.checkChar, doneSymbols, cancelledSymbols),
    });

    const isActive = isCardFilterActive(cardFilter);
    const matches = (item: Item) => !isActive || matchesCardFilter(cardFilter, toCard(item), todayISO);
    const visibleCards = isActive ? cards.filter(matches).length : cards.length;

    return {
      filter: cardFilter,
      isActive,
      tags: collectFilterTags(cards.map(toCard)),
      totalCards: cards.length,
      visibleCards,
      matches,
      setFilter: (next: CardFilterState) => view.setCardFilter(next),
    };
  }, [boardData, cardFilter, stateManager, view]);

  const searchValue = useSearchValue(
    boardData,
    debouncedSearchQuery,
    setSearchQuery,
    setDebouncedSearchQuery,
    setIsSearching
  );

  return (
    <DndScope id={view.id}>
      <KanbanContext.Provider value={kanbanContext}>
        <CardFilterContext.Provider value={cardFilterValue}>
          <SearchContext.Provider value={searchValue}>
          <div
            ref={rootRef}
            className={classcat([
              baseClassName,
              {
                'something-is-dragging': isAnythingDragging,
              },
              ...getCSSClass(boardData.data.frontmatter),
            ])}
            {...html5DragHandlers}
          >
            {(isLaneFormVisible || boardData.children.length === 0) && (
              <LaneForm onNewLane={onNewLane} closeLaneForm={closeLaneForm} />
            )}
            {isSearching && (
              <div className={c('search-wrapper')}>
                <input
                  ref={searchRef}
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery((e.target as HTMLInputElement).value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setSearchQuery('');
                      setDebouncedSearchQuery('');
                      (e.target as HTMLInputElement).blur();
                      setIsSearching(false);
                    }
                  }}
                  type="text"
                  className={c('filter-input')}
                  placeholder={t('Search...')}
                />
                <a
                  className={`${c('search-cancel-button')} clickable-icon`}
                  onClick={() => {
                    setSearchQuery('');
                    setDebouncedSearchQuery('');
                    setIsSearching(false);
                  }}
                  aria-label={t('Cancel')}
                >
                  <Icon name="lucide-x" />
                </a>
              </div>
            )}
            {boardView !== 'table' && <CardFilterBar />}
            {boardView === 'table' ? (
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
                    <Lanes lanes={boardData.children} collapseDir={axis} />
                    <SortPlaceholder
                      accepts={boardAccepts}
                      className={c('lane-placeholder')}
                      index={boardData.children.length}
                    />
                  </Sortable>
                </div>
              </ScrollContainer>
            )}
          </div>
          </SearchContext.Provider>
        </CardFilterContext.Provider>
      </KanbanContext.Provider>
    </DndScope>
  );
};

/**
 * B6.4: панель сохранённых фильтров. Обычные `<select>` — их можно пройти
 * клавиатурой и прочитать скринридером, и они не создают скрытых действий.
 */
const CardFilterBar = () => {
  const cardFilter = useContext(CardFilterContext);

  if (!cardFilter) return null;

  const { filter, tags, isActive, totalCards, visibleCards, setFilter } = cardFilter;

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
    <div className={c('card-filters')} role="toolbar" aria-label={t('Card filters')}>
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

      {isActive && (
        <>
          <span className={c('card-filter-count')} aria-live="polite">
            {`${visibleCards}/${totalCards}`}
          </span>
          <button
            className={`${c('card-filter-reset')} clickable-icon`}
            aria-label={t('Clear filter')}
            onClick={() => setFilter({ preset: 'none' })}
          >
            <Icon name="lucide-x" />
          </button>
        </>
      )}
    </div>
  );
};
