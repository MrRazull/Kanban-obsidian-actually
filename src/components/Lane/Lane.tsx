import animateScrollTo from 'animated-scroll-to';
import classcat from 'classcat';
import update from 'immutability-helper';
import { Fragment, memo, useCallback, useContext, useMemo, useRef, useState } from 'preact/compat';
import {
  DraggableProps,
  Droppable,
  StaticDroppable,
  useNestedEntityPath,
} from 'src/dnd/components/Droppable';
import { ScrollContainer } from 'src/dnd/components/ScrollContainer';
import { SortPlaceholder } from 'src/dnd/components/SortPlaceholder';
import { Sortable, StaticSortable } from 'src/dnd/components/Sortable';
import { useDragHandle } from 'src/dnd/managers/DragManager';
import { frontmatterKey } from 'src/parsers/common';
import { getTaskStatusDone } from 'src/parsers/helpers/inlineMetadata';

import { Items } from '../Item/Item';
import { ItemForm } from '../Item/ItemForm';
import { CardFilterContext, KanbanContext, SearchContext, SortContext } from '../context';
import { c, generateInstanceId } from '../helpers';
import { DataTypes, EditState, EditingState, Item, Lane } from '../types';
import { LaneHeader } from './LaneHeader';
import { t } from 'src/lang/helpers';
import { FocusVisibility, getCardDueDateISO } from './laneVisibility';
import { groupCardsBySwimlane, normalizeSwimlaneMode, SwimlaneMode } from './swimlanes';

const laneAccepts = [DataTypes.Item];

export interface DraggableLaneProps {
  lane: Lane;
  laneIndex: number;
  isStatic?: boolean;
  collapseDir: 'horizontal' | 'vertical';
  isCollapsed?: boolean;
  /** W2: лейн свёрнут фокус-режимом (а не пользователем) — разворот снимает фокус. */
  isEmptyCollapsedByFocus?: boolean;
  onExpandFocusLane?: (laneId: string) => void;
  /** Active transient grouping mode from the board toolbar. */
  swimlaneMode?: SwimlaneMode;
}

function DraggableLaneRaw({
  isStatic,
  lane,
  laneIndex,
  collapseDir,
  isCollapsed = false,
  isEmptyCollapsedByFocus,
  onExpandFocusLane,
  swimlaneMode: activeSwimlaneMode,
}: DraggableLaneProps) {
  const [editState, setEditState] = useState<EditState>(EditingState.cancel);
  const [isSorting, setIsSorting] = useState(false);

  const { stateManager, boardModifiers, view } = useContext(KanbanContext);
  const search = useContext(SearchContext);
  const boundRow = useContext(CardFilterContext)?.boundRow;

  const boardView = view.useViewState(frontmatterKey);
  const path = useNestedEntityPath(laneIndex);
  const laneWidth = stateManager.useSetting('lane-width');
  const fullWidth = boardView === 'list' && stateManager.useSetting('full-list-lane-width');
  const insertionMethod = stateManager.useSetting('new-card-insertion-method');
  const laneStyles = useMemo(
    () =>
      !(isCollapsed && collapseDir === 'horizontal') && (fullWidth || laneWidth)
        ? { width: fullWidth ? '100%' : `${laneWidth}px` }
        : undefined,
    [fullWidth, laneWidth, isCollapsed]
  );

  const elementRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const dragHandleRef = useRef<HTMLDivElement>(null);

  const bindHandle = useDragHandle(measureRef, dragHandleRef);

  const shouldMarkItemsComplete = !!lane.data.shouldMarkItemsComplete;
  const isCompactPrepend = insertionMethod === 'prepend-compact';
  const shouldPrepend = isCompactPrepend || insertionMethod === 'prepend';

  // W2: swim lanes. Группировка только для отображения — порядок карточек
  // внутри групп и сам markdown доски не меняются (D38).
  const configuredSwimlaneMode = normalizeSwimlaneMode(stateManager.useSetting('swimlane-group-by'));
  const swimlaneMode = activeSwimlaneMode ?? configuredSwimlaneMode;
  const swimlaneGroups = useMemo(
    () =>
      groupCardsBySwimlane(lane.children, swimlaneMode, (item) => {
        const titleRaw = item.data.taskBinding ? boundRow?.(item)?.title ?? '' : item.data.titleRaw;
        return {
          titleRaw,
          tags: item.data.taskBinding ? titleRaw.match(/#[\p{L}\p{M}\d_/-]+/gu) || [] : item.data.metadata.tags,
          dateISO: getCardDueDateISO(titleRaw, item.data.metadata.date?.format('YYYY-MM-DD')),
        };
      }, t),
    [lane.children, swimlaneMode, boundRow]
  );
  const hasSwimlaneGroups = swimlaneGroups.length > 0;
  const swimlaneItemIndices = useMemo(() => {
    if (!hasSwimlaneGroups) return undefined;
    const indices = new Map<string, number>();
    lane.children.forEach((item, index) => indices.set(item.id, index));
    return indices;
  }, [lane.children, hasSwimlaneGroups]);

  const toggleIsCollapsed = useCallback(() => {
    // Если лейн свёрнут фокус-режимом, «развернуть» = запомнить его в памяти
    // фокуса, а не писать в состояние доски (D41).
    if (isEmptyCollapsedByFocus && onExpandFocusLane) {
      onExpandFocusLane(lane.id);
      return;
    }

    stateManager.setState((board) => {
      const collapseState = [...view.getViewState('list-collapse')];
      collapseState[laneIndex] = !collapseState[laneIndex];
      view.setViewState('list-collapse', collapseState);
      return update(board, {
        data: { settings: { 'list-collapse': { $set: collapseState } } },
      });
    });
  }, [stateManager, laneIndex, isEmptyCollapsedByFocus, onExpandFocusLane, lane.id]);

  const addItems = useCallback(
    (items: Item[]) => {
      boardModifiers[shouldPrepend ? 'prependItems' : 'appendItems'](
        [...path, lane.children.length - 1],
        items.map((item) =>
          update(item, {
            data: {
              checked: {
                // Mark the item complete if we're moving into a completed lane
                $set: shouldMarkItemsComplete,
              },
              checkChar: {
                $set: shouldMarkItemsComplete ? getTaskStatusDone(stateManager.app) : ' ',
              },
            },
          })
        )
      );

      // TODO: can we find a less brute force way to do this?
      view.getWindow().setTimeout(() => {
        const laneItems = elementRef.current?.getElementsByClassName(c('lane-items'));

        if (laneItems.length) {
          animateScrollTo([0, shouldPrepend ? 0 : laneItems[0].scrollHeight], {
            elementToScroll: laneItems[0],
            speed: 200,
            minDuration: 150,
            easing: (x: number) => {
              return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
            },
          });
        }
      });
    },
    [boardModifiers, path, lane, shouldPrepend]
  );

  const DroppableComponent = isStatic ? StaticDroppable : Droppable;
  const SortableComponent = isStatic ? StaticSortable : Sortable;
  const CollapsedDropArea = !isCollapsed || isStatic ? Fragment : Droppable;
  const dropAreaProps: DraggableProps = useMemo(() => {
    if (!isCollapsed || isStatic) return {} as any;
    const data = {
      id: generateInstanceId(),
      type: 'lane',
      accepts: [DataTypes.Item],
      acceptsSort: [DataTypes.Lane],
    };
    return {
      elementRef: elementRef,
      measureRef: measureRef,
      id: data.id,
      index: laneIndex,
      data: data,
    };
  }, [isCollapsed, laneIndex, isStatic]);

  return (
    <SortContext.Provider value={lane.data.sorted ?? null}>
      <div
        ref={measureRef}
        className={classcat([
          c('lane-wrapper'),
          {
            'is-sorting': isSorting,
            'collapse-horizontal': isCollapsed && collapseDir === 'horizontal',
            'collapse-vertical': isCollapsed && collapseDir === 'vertical',
          },
        ])}
        style={laneStyles}
        role="group"
        aria-label={lane.data.title}
      >
        <div
          data-count={lane.children.length}
          ref={elementRef}
          className={classcat([c('lane'), { 'will-prepend': shouldPrepend }])}
        >
          <CollapsedDropArea {...dropAreaProps}>
            <LaneHeader
              bindHandle={bindHandle}
              laneIndex={laneIndex}
              lane={lane}
              setIsItemInputVisible={isCompactPrepend ? setEditState : undefined}
              isCollapsed={isCollapsed}
              toggleIsCollapsed={toggleIsCollapsed}
            />

            {!search?.query && !isCollapsed && shouldPrepend && (
              <ItemForm
                addItems={addItems}
                hideButton={isCompactPrepend}
                editState={editState}
                setEditState={setEditState}
              />
            )}

            {!isCollapsed && (
              <DroppableComponent
                elementRef={elementRef}
                measureRef={measureRef}
                id={lane.id}
                index={laneIndex}
                data={lane}
              >
                <ScrollContainer
                  className={classcat([c('lane-items'), c('vertical')])}
                  id={lane.id}
                  index={laneIndex}
                  isStatic={isStatic}
                  triggerTypes={laneAccepts}
                  role="list"
                  ariaLabel={lane.data.title}
                >
                  <SortableComponent onSortChange={setIsSorting} axis="vertical">
                    {hasSwimlaneGroups ? (
                      swimlaneGroups.map((group) => (
                        <div className="kanban-w2-swimlane-group" key={group.key}>
                          <div className="kanban-w2-swimlane-header">{group.label}</div>
                          <Items
                            items={group.items}
                            itemIndices={swimlaneItemIndices}
                            isStatic={isStatic}
                            shouldMarkItemsComplete={shouldMarkItemsComplete}
                          />
                        </div>
                      ))
                    ) : (
                      <Items
                        items={lane.children}
                        isStatic={isStatic}
                        shouldMarkItemsComplete={shouldMarkItemsComplete}
                      />
                    )}
                    <SortPlaceholder
                      accepts={laneAccepts}
                      index={lane.children.length}
                      isStatic={isStatic}
                    />
                  </SortableComponent>
                </ScrollContainer>
              </DroppableComponent>
            )}

            {!search?.query && !isCollapsed && !shouldPrepend && (
              <ItemForm addItems={addItems} editState={editState} setEditState={setEditState} />
            )}
          </CollapsedDropArea>
        </div>
      </div>
    </SortContext.Provider>
  );
}

export const DraggableLane = memo(DraggableLaneRaw);

export interface LanesProps {
  lanes: Lane[];
  collapseDir: 'horizontal' | 'vertical';
  /** W2: результат фокус-режима. Если не передан — поведение как раньше. */
  focusVisibility?: FocusVisibility;
  onExpandFocusLane?: (laneId: string) => void;
  swimlaneMode?: SwimlaneMode;
  revealedItemId?: string | null;
}

function LanesRaw({ lanes, collapseDir, focusVisibility, onExpandFocusLane, swimlaneMode, revealedItemId }: LanesProps) {
  const search = useContext(SearchContext);
  const { view } = useContext(KanbanContext);
  const boardView = view.useViewState(frontmatterKey) || 'board';
  const collapseState = view.useViewState('list-collapse') || [];

  return (
    <>
      {lanes.map((lane, i) => {
        const containsReveal = !!revealedItemId && lane.children.some((item) => item.id === revealedItemId);
        if (focusVisibility?.hidden.includes(lane.id) && !containsReveal) return null;

        return (
          <DraggableLane
            collapseDir={collapseDir}
            isCollapsed={!containsReveal && (
              (search?.query && !search.lanes.has(lane)) ||
              !!collapseState[i] ||
              !!focusVisibility?.collapsed.includes(lane.id)
            )}
            isEmptyCollapsedByFocus={!containsReveal && !!focusVisibility?.collapsed.includes(lane.id)}
            onExpandFocusLane={onExpandFocusLane}
            swimlaneMode={swimlaneMode}
            key={boardView + lane.id}
            lane={lane}
            laneIndex={i}
          />
        );
      })}
    </>
  );
}

export const Lanes = memo(LanesRaw);
