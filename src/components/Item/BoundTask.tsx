import { Menu } from 'obsidian';
import { memo, useContext, useEffect, useMemo, useState } from 'preact/compat';
import { itemBinding } from '../../features/taskBindingRef';
import type { SourceTask } from '../../features/taskBindingSource';
import { isTaskCheckCharDone } from '../../parsers/helpers/inlineMetadata';
import { KanbanContext } from '../context';
import { Icon } from '../Icon/Icon';
import { c } from '../helpers';
import type { Item } from '../types';

// This component cannot edit the raw board marker. All actions target the
// checked source block or the location of the reference on the board.
export const BoundTask = memo(function BoundTask({item, isStatic}: {item: Item; isStatic?: boolean}) {
  const { view, stateManager } = useContext(KanbanContext);
  const links = view.plugin.taskBindings;
  const ref = useMemo(() => itemBinding(item), [item.data.titleRaw]);
  const [row, setRow] = useState<SourceTask | null | undefined>(() => links.store.current(ref));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setRow(links.store.current(ref));
    return links.store.watch(ref, setRow);
  }, [links, ref]);
  const done = row && isTaskCheckCharDone(row.status, stateManager.app);
  const change = async (mode: 'toggle' | 'edit') => {
    if (!row || busy || isStatic) return;
    setBusy(true);
    try { await links.change(stateManager.file, ref, row, mode); }
    finally { setBusy(false); }
  };
  const open = () => links.goToSource(ref);
  const note = ref.path.split('/').pop().slice(0, -3);
  const menu = (at: { x: number; y: number }) => {
    if (isStatic) return;
    const actions = new Menu();
    if (row) {
      actions.addItem(entry => entry.setTitle('Изменить задачу').setIcon('pencil').onClick(() => change('edit')));
      actions.addItem(entry => entry.setTitle('Открыть в заметке').setIcon('file-text').onClick(open));
      if (stateManager.state.children.length > 1) {
        actions.addItem(entry => entry.setTitle('Переместить в колонку…').setIcon('columns-3').onClick(() => {
          const columns = new Menu();
          stateManager.state.children.forEach((lane, i) => {
            const here = lane.children.some(c => c.id === item.id);
            columns.addItem(option => option.setTitle(lane.data.title).setChecked(here).setDisabled(here)
              .onClick(() => links.move(stateManager.file, ref, i, lane.data.title)));
          });
          columns.showAtPosition(at);
        }));
      }
      actions.addSeparator();
    }
    actions.addItem(entry => entry.setTitle('Отвязать от доски').setIcon('unlink').onClick(() => links.unlink(stateManager.file, ref)));
    actions.showAtPosition(at);
  };
  const due = row?.title.match(/(?:^|\s)📅\s*(\d{4}-\d{2}-\d{2})(?=\s|$)/);
  const clean = row?.title.replace(/(?:^|\s)[📅✅]\s*\d{4}-\d{2}-\d{2}(?=\s|$)/gu, ' ').trim();
  const tags = clean?.match(/(?:^|\s)#[\p{L}\p{M}\d_/-]+(?=\s|$)/gu)?.map(tag => tag.trim());
  const title = clean?.replace(/(?:^|\s)#[\p{L}\p{M}\d_/-]+(?=\s|$)/gu, ' ').trim() || clean || row?.title;
  return (
    <div className={c('item-content-wrapper') + ' kanban-bound-task'} data-item-id={item.id}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); menu({x: e.clientX, y: e.clientY}); }}>
      <div className={c('item-title-wrapper')}>
        <div className="kanban-bound-task__body">
          {row ? (
            <div className="kanban-bound-task__main">
              <input type="checkbox" className="task-list-item-checkbox" data-ignore-drag={true}
                aria-label={'Выполнено · ' + title} checked={!!done} data-task={row.status}
                disabled={!!isStatic || busy} onChange={e => { e.currentTarget.checked = !!done; void change('toggle'); }}/>
              <button type="button" className="kanban-bound-task__title" aria-label={'Изменить задачу · ' + title}
                disabled={!!isStatic || busy} onClick={() => void change('edit')}>{title}</button>
            </div>
          ) : <div className="kanban-bound-task__missing" role="status">{row === undefined ?
            'Открываем задачу…' : 'Задача не найдена. Проверьте заметку или снимите связь.'}</div>}
          <div className="kanban-bound-task__meta" data-ignore-drag={true}>
            {title !== clean && tags?.map((tag, i) => <span className="kanban-bound-task__tag" key={i}>{tag}</span>)}
            {due && <time dateTime={due[1]} aria-label={'Срок · ' + due[1]}><Icon name="calendar-days" />{due[1].split('-').reverse().join('.')}</time>}
            <button type="button" className="kanban-bound-task__source" title={ref.path}
              aria-label={'Открыть в заметке · ' + ref.path} onClick={open} disabled={!!isStatic || !row}>
              <Icon name="link" /><span>{note}</span>
            </button>
          </div>
        </div>
        {!isStatic && <button className="clickable-icon kanban-bound-task__menu" type="button"
          aria-label="Действия со связанной задачей" data-ignore-drag={true} onClick={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            menu({ x: rect.left, y: rect.bottom });
          }}><Icon name="more-horizontal" /></button>}
      </div>
    </div>
  );
});
