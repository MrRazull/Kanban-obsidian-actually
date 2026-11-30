import { EditorView } from '@codemirror/view';
import { memo } from 'preact/compat';
import { Notice } from 'obsidian';
import {
  Dispatch,
  StateUpdater,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'preact/hooks';
import { useNestedEntityPath } from 'src/dnd/components/Droppable';
import { getEntityFromPath } from 'src/dnd/util/data';
import { Path } from 'src/dnd/types';
import { collectDoneSymbols, isDoneSymbol } from 'src/helpers/taskStatus';
import { getTaskStatusDone, getTasksPluginSettings } from 'src/parsers/helpers/inlineMetadata';
import { t } from 'src/lang/helpers';
import {
  appendCardSource,
  getCardSource,
  removeCardSourceMetadata,
} from 'src/helpers/cardSource';

import { MarkdownEditor, allowNewLine } from '../Editor/MarkdownEditor';
import {
  MarkdownClonedPreviewRenderer,
  MarkdownRenderer,
} from '../MarkdownRenderer/MarkdownRenderer';
import { KanbanContext, SearchContext } from '../context';
import { c, useGetDateColorFn, useGetTagColorFn } from '../helpers';
import { EditState, EditingState, Item, isEditing } from '../types';
import {
  findCurrentSubtask,
  normalizeSubtaskDisplay,
  renderSubtaskMarkdown,
  toggleSubtaskLine,
} from './subtasks';
import { DateAndTime, RelativeDate } from './DateAndTime';
import { InlineMetadata } from './InlineMetadata';
import {
  constructDatePicker,
  constructMenuDatePickerOnChange,
  constructMenuTimePickerOnChange,
  constructTimePicker,
} from './helpers';

export function useDatePickers(item: Item, explicitPath?: Path) {
  const { stateManager, boardModifiers } = useContext(KanbanContext);
  const path = explicitPath || useNestedEntityPath();

  return useMemo(() => {
    const onEditDate = (e: MouseEvent) => {
      constructDatePicker(
        e.view,
        stateManager,
        { x: e.clientX, y: e.clientY },
        constructMenuDatePickerOnChange({
          stateManager,
          boardModifiers,
          item,
          hasDate: true,
          path,
        }),
        item.data.metadata.date?.toDate()
      );
    };

    const onEditTime = (e: MouseEvent) => {
      constructTimePicker(
        e.view, // Preact uses real events, so this is safe
        stateManager,
        { x: e.clientX, y: e.clientY },
        constructMenuTimePickerOnChange({
          stateManager,
          boardModifiers,
          item,
          hasTime: true,
          path,
        }),
        item.data.metadata.time
      );
    };

    return {
      onEditDate,
      onEditTime,
    };
  }, [boardModifiers, path, item, stateManager]);
}

export interface ItemContentProps {
  item: Item;
  setEditState: Dispatch<StateUpdater<EditState>>;
  searchQuery?: string;
  showMetadata?: boolean;
  editState: EditState;
  isStatic: boolean;
}

export function Tags({
  tags,
  searchQuery,
  alwaysShow,
}: {
  tags?: string[];
  searchQuery?: string;
  alwaysShow?: boolean;
}) {
  const { stateManager } = useContext(KanbanContext);
  const getTagColor = useGetTagColorFn(stateManager);
  const search = useContext(SearchContext);
  const shouldShow = stateManager.useSetting('move-tags') || alwaysShow;

  if (!tags.length || !shouldShow) return null;

  return (
    <div className={c('item-tags')}>
      {tags.map((tag, i) => {
        const tagColor = getTagColor(tag);

        return (
          <a
            href={tag}
            onClick={(e) => {
              e.preventDefault();

              const tagAction = stateManager.getSetting('tag-action');
              if (search && tagAction === 'kanban') {
                search.search(tag, true);
                return;
              }

              (stateManager.app as any).internalPlugins
                .getPluginById('global-search')
                .instance.openGlobalSearch(`tag:${tag}`);
            }}
            key={i}
            className={`tag ${c('item-tag')} ${
              searchQuery && tag.toLocaleLowerCase().contains(searchQuery) ? 'is-search-match' : ''
            }`}
            style={
              tagColor && {
                '--tag-color': tagColor.color,
                '--tag-background': tagColor.backgroundColor,
              }
            }
          >
            <span>{tag[0]}</span>
            {tag.slice(1)}
          </a>
        );
      })}
    </div>
  );
}

export const ItemContent = memo(function ItemContent({
  item,
  editState,
  setEditState,
  searchQuery,
  showMetadata = true,
  isStatic,
}: ItemContentProps) {
  const { stateManager, filePath, boardModifiers } = useContext(KanbanContext);
  const getDateColor = useGetDateColorFn(stateManager);
  const titleRef = useRef<string | null>(null);
  const subtaskDisplay = normalizeSubtaskDisplay(stateManager.useSetting('subtask-display'));
  const renderedMarkdown = useMemo(
    () => renderSubtaskMarkdown(item.data.title, subtaskDisplay),
    [item.data.title, subtaskDisplay.subtaskText, subtaskDisplay.subtaskCheckbox]
  );

  useEffect(() => {
    if (editState === EditingState.complete) {
      if (titleRef.current !== null) {
        const source = getCardSource(item.data.titleRaw);
        const titleRaw = source
          ? appendCardSource(titleRef.current, source)
          : titleRef.current;
        boardModifiers.updateItem(path, stateManager.updateItemContent(item, titleRaw));
      }
      titleRef.current = null;
    } else if (editState === EditingState.cancel) {
      titleRef.current = null;
    }
  }, [editState, stateManager, item]);

  const path = useNestedEntityPath();
  const { onEditDate, onEditTime } = useDatePickers(item);
  const onSubmit = useCallback(() => {
    const source = getCardSource(item.data.titleRaw);
    const draft = titleRef.current;
    if (source && draft !== null && getCardSource(appendCardSource(draft, source)) !== source) {
      new Notice(t('Check card Markdown to keep the source link.'));
      return;
    }
    setEditState(EditingState.complete);
  }, [item, setEditState]);
  const onEnter = useCallback(
    (cm: EditorView, mod: boolean, shift: boolean) => {
      if (!allowNewLine(stateManager, mod, shift)) {
        onSubmit();
        return true;
      }
    },
    [onSubmit, stateManager]
  );

  const onWrapperClick = useCallback(
    (e: MouseEvent) => {
      if (e.targetNode.instanceOf(HTMLElement)) {
        if (e.targetNode.hasClass(c('item-metadata-date'))) {
          onEditDate(e);
        } else if (e.targetNode.hasClass(c('item-metadata-time'))) {
          onEditTime(e);
        }
      }
    },
    [onEditDate, onEditTime]
  );

  const onEscape = useCallback(() => {
    setEditState(EditingState.cancel);
    return true;
  }, [item]);

  const onCheckboxContainerClick = useCallback(
    (e: PointerEvent) => {
      if (isStatic || !subtaskDisplay.subtaskCheckbox) return;

      const target = e.target as HTMLElement;

      if (target.hasClass('task-list-item-checkbox')) {
        if (target.dataset.src) {
          return;
        }

        const checkboxIndex = parseInt(target.dataset.checkboxIndex, 10);
        if (!Number.isInteger(checkboxIndex) || checkboxIndex < 0) return;

        // Resolve against the current board by stable ID. A stale DOM node must
        // not apply its old path/index to a different card after a move/delete.
        const current = findCurrentSubtask(
          stateManager.state,
          item.id,
          item.data.titleRaw,
          checkboxIndex
        );
        if (!current) return;
        const currentItem = getEntityFromPath(stateManager.state, current.path) as Item;
        if (currentItem.id !== item.id || currentItem.data.titleRaw !== current.titleRaw) return;

        const taskSettings = getTasksPluginSettings(stateManager.app)?.statusSettings ?? null;
        const doneSymbols = collectDoneSymbols(taskSettings);
        const nextChar = isDoneSymbol(current.checkbox.checkChar, doneSymbols) ? ' ' : getTaskStatusDone(stateManager.app);
        const checked = toggleSubtaskLine(current.titleRaw, checkboxIndex, nextChar);
        if (checked === null) return;

        const updated = stateManager.updateItemContent(currentItem, checked);

        boardModifiers.updateItem(current.path, updated);
      }
    },
    [boardModifiers, stateManager, item, subtaskDisplay.subtaskCheckbox, isStatic]
  );

  if (!isStatic && isEditing(editState)) {
    return (
      <div className={c('item-input-wrapper')}>
        <MarkdownEditor
          editState={editState}
          className={c('item-input')}
          onEnter={onEnter}
          onEscape={onEscape}
          onSubmit={onSubmit}
          value={removeCardSourceMetadata(item.data.titleRaw)}
          onChange={(update) => {
            if (update.docChanged) {
              titleRef.current = update.state.doc.toString().trim();
            }
          }}
        />
      </div>
    );
  }

  return (
    <div
      // This wrapper only delegates clicks to the date/time controls below; it is
      // not a control itself, so it must not claim an interactive role.
      role="presentation"
      onClick={onWrapperClick}
      className={c('item-title')}
    >
      {isStatic ? (
        <MarkdownClonedPreviewRenderer
          entityId={item.id}
          className={c('item-markdown')}
          markdownString={renderedMarkdown}
          searchQuery={searchQuery}
          onPointerUp={onCheckboxContainerClick}
        />
      ) : (
        <MarkdownRenderer
          entityId={item.id}
          className={c('item-markdown')}
          markdownString={renderedMarkdown}
          searchQuery={searchQuery}
          onPointerUp={onCheckboxContainerClick}
        />
      )}
      {showMetadata && (
        <div className={c('item-metadata')}>
          <RelativeDate item={item} stateManager={stateManager} />
          <DateAndTime
            item={item}
            stateManager={stateManager}
            filePath={filePath}
            getDateColor={getDateColor}
          />
          <InlineMetadata item={item} stateManager={stateManager} />
          <Tags tags={item.data.metadata.tags} searchQuery={searchQuery} />
        </div>
      )}
    </div>
  );
});
