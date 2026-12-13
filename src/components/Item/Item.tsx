import classcat from 'classcat';
import {
  JSX,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'preact/compat';
import { Droppable, useNestedEntityPath } from 'src/dnd/components/Droppable';
import { DndManagerContext } from 'src/dnd/components/context';
import { useDragHandle } from 'src/dnd/managers/DragManager';
import { getAdjacentCardIndex, shouldHandleCardArrow } from 'src/helpers/cardNavigation';
import { frontmatterKey } from 'src/parsers/common';
import { t } from 'src/lang/helpers';
import { collectDoneSymbols, isDoneSymbol } from 'src/helpers/taskStatus';
import { getTasksPluginSettings } from 'src/parsers/helpers/inlineMetadata';

import { BulkCardSelectionControl } from '../BulkCardSelection';
import { Icon } from '../Icon/Icon';
import { KanbanContext, CardFilterContext, SearchContext } from '../context';
import { c } from '../helpers';
import { getPriorityLevel } from '../Lane/swimlanes';
import { EditState, EditingState, Item, isEditing } from '../types';
import { ItemCheckbox } from './ItemCheckbox';
import { BoundTask } from './BoundTask';
import { ItemContent } from './ItemContent';
import { useItemMenu } from './ItemMenu';
import { ItemMenuButton } from './ItemMenuButton';
import { ItemMetadata } from './MetadataTable';
import { getItemClassModifiers } from './helpers';
import { describeSubtasks, normalizeSubtaskDisplay } from './subtasks';

export interface DraggableItemProps {
  item: Item;
  itemIndex: number;
  isStatic?: boolean;
  shouldMarkItemsComplete?: boolean;
  listItem?: boolean;
}

export interface ItemInnerProps {
  item: Item;
  isStatic?: boolean;
  shouldMarkItemsComplete?: boolean;
  isMatch?: boolean;
  searchQuery?: string;
}

const OrdinaryItem = memo(function OrdinaryItem({
  item,
  shouldMarkItemsComplete,
  isMatch,
  searchQuery,
  isStatic,
}: ItemInnerProps) {
  const { stateManager, boardModifiers, view, workflowUi, openCardDetails } = useContext(KanbanContext);
  const [editState, setEditState] = useState<EditState>(EditingState.cancel);

  // W2: цвет карточки по приоритету и индикатор подзадач. Оба параметра —
  // только отображение: ни `item`, ни файл доски не меняются (D31, D38, D42).
  const colorByPriority = stateManager.useSetting('card-color-by-priority');
  const subtaskDisplay = normalizeSubtaskDisplay(stateManager.useSetting('subtask-display'));

  const priorityLevel = colorByPriority
    ? getPriorityLevel(item.data.titleRaw, item.data.metadata.tags)
    : 0;
  const priorityClass = priorityLevel ? `kanban-w2-priority-p${priorityLevel}` : null;

  const subtaskDoneSymbols = subtaskDisplay.indicator
    ? collectDoneSymbols(getTasksPluginSettings(stateManager.app)?.statusSettings ?? null)
    : [];
  const subtaskProgress = subtaskDisplay.indicator
    ? describeSubtasks(item.data.titleRaw, char => isDoneSymbol(char, subtaskDoneSymbols))
    : null;
  const subtaskIndicator = subtaskProgress?.indicator || '';

  const dndManager = useContext(DndManagerContext);

  useEffect(() => {
    const handler = () => {
      if (isEditing(editState)) setEditState(EditingState.cancel);
    };

    dndManager.dragManager.emitter.on('dragStart', handler);
    return () => {
      dndManager.dragManager.emitter.off('dragStart', handler);
    };
  }, [dndManager, editState]);

  useEffect(() => {
    if (item.data.forceEditMode) {
      setEditState({ x: 0, y: 0 });
    }
  }, [item.data.forceEditMode]);

  const path = useNestedEntityPath();

  const showItemMenu = useItemMenu({
    boardModifiers,
    item,
    setEditState: setEditState,
    stateManager,
    view,
    path,
  });

  const onContextMenu: JSX.MouseEventHandler<HTMLDivElement> = useCallback(
    (e) => {
      if (isEditing(editState)) return;
      if (
        e.targetNode.instanceOf(HTMLAnchorElement) &&
        (e.targetNode.hasClass('internal-link') || e.targetNode.hasClass('external-link'))
      ) {
        return;
      }
      showItemMenu(e);
    },
    [showItemMenu, editState]
  );

  const onDoubleClick: JSX.MouseEventHandler<HTMLDivElement> = useCallback(
    (e) => setEditState({ x: e.clientX, y: e.clientY }),
    [setEditState]
  );

  const ignoreAttr = useMemo(() => {
    if (isEditing(editState)) {
      return {
        'data-ignore-drag': true,
      };
    }

    return {};
  }, [editState]);

  return (
    <div
      // eslint-disable-next-line react/no-unknown-property
      onDblClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={classcat([c('item-content-wrapper'), priorityClass])}
      {...ignoreAttr}
    >
      <div className={c('item-title-wrapper')} {...ignoreAttr}>
        <BulkCardSelectionControl item={item} showLabel />
        <ItemCheckbox
          boardModifiers={boardModifiers}
          item={item}
          path={path}
          shouldMarkItemsComplete={shouldMarkItemsComplete}
          forceShowCheckbox={subtaskDisplay.cardCheckbox}
          stateManager={stateManager}
        />
        <ItemContent
          item={item}
          searchQuery={isMatch ? searchQuery : undefined}
          setEditState={setEditState}
          editState={editState}
          isStatic={isStatic}
        />
        {workflowUi && openCardDetails && !isStatic && !isEditing(editState) && (
          <button
            type="button"
            className="kanban-workflow-details-button clickable-icon"
            data-ignore-drag={true}
            aria-label={t('Open card details')}
            title={t('Open card details')}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openCardDetails(item.id, event.currentTarget);
            }}
            // eslint-disable-next-line react/no-unknown-property
            onDblClick={(event) => event.stopPropagation()}
          >
            <Icon name="lucide-file-text" />
          </button>
        )}
        {subtaskProgress && subtaskIndicator && (
          <span className="kanban-w2-subtask-indicator" aria-label={
            t('Completed subtasks: {done} of {total}')
              .replace('{done}', String(subtaskProgress.summary.done))
              .replace('{total}', String(subtaskProgress.summary.total))
          }>
            {subtaskIndicator}
          </span>
        )}
        {priorityLevel > 0 && <span className="kanban-w2-priority-label">{`P${priorityLevel}`}</span>}
        <ItemMenuButton editState={editState} setEditState={setEditState} showMenu={showItemMenu} />
      </div>
      <ItemMetadata searchQuery={isMatch ? searchQuery : undefined} item={item} />
    </div>
  );
});

export const DraggableItem = memo(function DraggableItem(props: DraggableItemProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const search = useContext(SearchContext);
  const { stateManager } = useContext(KanbanContext);

  const { itemIndex, ...innerProps } = props;
  const ItemInner: typeof OrdinaryItem = props.item.data.taskBinding ? BoundTask : OrdinaryItem;

  const bindHandle = useDragHandle(measureRef, measureRef);

  const isMatch = search?.query ? innerProps.item.data.titleSearch.includes(search.query) : false;
  const classModifiers: string[] = getItemClassModifiers(innerProps.item, stateManager.app);

  // B6.5 шаг 4b: ↑/↓ переводят фокус между карточками внутри своей колонки.
  // Логика «наше ли это событие» и «какой индекс следующий» — чистая, в
  // helpers/cardNavigation; здесь только поиск списка в DOM и перевод фокуса.
  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;

    const direction = shouldHandleCardArrow({
      key: e.key,
      isComposing: (e as KeyboardEvent & { isComposing?: boolean }).isComposing,
      keyCode: e.keyCode,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      targetTagName: target?.tagName,
      // Редактор карточки — contenteditable-блок CodeMirror, а не input/textarea,
      // поэтому стрелки внутри него надо распознать отдельно, иначе фокус
      // уедет на соседнюю карточку вместо движения каретки.
      targetIsEditable: !!target?.isContentEditable,
    });

    if (!direction) return;

    const wrapper = measureRef.current;
    const list = wrapper?.closest('[role="list"]');

    if (!list || !wrapper) return;

    const cards = Array.from(list.querySelectorAll(':scope > [role="listitem"], :scope > .kanban-w2-swimlane-group > [role="listitem"]'));
    const nextIndex = getAdjacentCardIndex(cards.indexOf(wrapper), direction, cards.length);

    // Границы списка: фокус остаётся на месте, но страница не должна
    // прокручиваться от стрелки внутри списка карточек.
    e.preventDefault();
    e.stopPropagation();

    if (nextIndex === null) return;

    (cards[nextIndex] as HTMLElement | null)?.focus();
  };

  return (
    <div
      ref={(el) => {
        measureRef.current = el;
        bindHandle(el);
      }}
      className={c('item-wrapper')}
      role={props.listItem ? 'listitem' : undefined}
      tabIndex={props.listItem ? 0 : undefined}
      data-item-id={props.listItem ? props.item.id : undefined}
      data-card-block-id={props.item.data.blockId || undefined}
      onKeyDown={props.listItem ? onKeyDown : undefined}
    >
      <div ref={elementRef} className={classcat([c('item'), ...classModifiers])}>
        {props.isStatic ? (
          <ItemInner
            {...innerProps}
            isMatch={isMatch}
            searchQuery={search?.query}
            isStatic={true}
          />
        ) : (
          <Droppable
            elementRef={elementRef}
            measureRef={measureRef}
            id={props.item.id}
            index={itemIndex}
            data={props.item}
          >
            <ItemInner {...innerProps} isMatch={isMatch} searchQuery={search?.query} />
          </Droppable>
        )}
      </div>
    </div>
  );
});

interface ItemsProps {
  isStatic?: boolean;
  items: Item[];
  shouldMarkItemsComplete: boolean;
  itemIndices?: Map<string, number>;
}

export const Items = memo(function Items({ isStatic, items, shouldMarkItemsComplete, itemIndices }: ItemsProps) {
  const search = useContext(SearchContext);
  const cardFilter = useContext(CardFilterContext);
  const { view } = useContext(KanbanContext);
  const boardView = view.useViewState(frontmatterKey);

  return (
    <>
      {items.map((item, i) => {
        // B6.4: фильтр-пресет скрывает карточку только в отображении; сам item
        // не меняется, поэтому файл доски остаётся прежним.
        const isRevealTarget = cardFilter?.revealedItemId === item.id;
        const hiddenBySearch = !isRevealTarget && search?.query && !search.items.has(item);
        const hiddenByFilter = !isRevealTarget && cardFilter?.isActive && !cardFilter.matches(item);

        return hiddenBySearch || hiddenByFilter ? null : (
          <DraggableItem
            key={boardView + item.id}
            item={item}
            itemIndex={itemIndices?.get(item.id) ?? i}
            shouldMarkItemsComplete={shouldMarkItemsComplete}
            isStatic={isStatic}
            listItem
          />
        );
      })}
    </>
  );
});
