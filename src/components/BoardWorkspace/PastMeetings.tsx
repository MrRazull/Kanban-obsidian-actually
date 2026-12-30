import type { TFile } from 'obsidian';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/compat';

import { assertNativeMarkdownViewsMatch, readWorkspaceNote, workspaceNoteText } from '../../helpers/workspaceNotes';
import { KanbanContext } from '../context';
import { Icon } from '../Icon/Icon';
import { PastMeetingAction } from './PastMeetingAction';
import { type MeetingItem, pastMeetingItems } from './pastMeetingItems';

interface PastMeetingsProps {
  file: TFile;
  path: string;
  saved: string;
  disabled: boolean;
  panelId: string;
}

const formatDate = (date: string) => date.split('-').reverse().join('.');
const changedMessage = 'Заметка изменилась. Список обновлён. Выберите пункт заново.';

export function PastMeetings({ file, path, saved, disabled, panelId }: PastMeetingsProps) {
  const { view } = useContext(KanbanContext);
  const [expanded, setExpanded] = useState(false);
  const [scope, setScope] = useState<'previous' | 'all'>();
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState<{ file: TFile; base: string; markdown: string }>();
  const toggle = useRef<HTMLButtonElement>(null);
  const sequence = useRef(0);
  const markdown = refresh?.file === file && refresh.base === saved ? refresh.markdown : saved;
  // Draft keystrokes leave the saved source untouched. Parse only a new snapshot.
  const overview = useMemo(() => pastMeetingItems(markdown), [markdown]);
  const previous = scope ? scope === 'previous' : overview.dateCount > 1;
  const groups = previous ? overview.previous : overview.all;
  const count = previous ? overview.previousCount : overview.total;
  const current = useRef({ file, path, saved, disabled, markdown, expanded });
  current.current = { file, path, saved, disabled, markdown, expanded };
  const changeScope = (next: 'previous' | 'all') => {
    if ((next === 'previous') === previous) return;
    ++sequence.current;
    setNotice('');
    setScope(next);
  };

  useEffect(() => {
    setRefresh(undefined);
    setNotice('');
  }, [saved, file, path]);

  // Navigation and linking share the same guard. A stale selection never follows
  // a neighbouring checkbox, even when both rows have identical text.
  const read = async (item?: MeetingItem) => {
    const start = current.current;
    if (!start.expanded || start.file !== file || start.path !== path) return null;
    if (item && (start.disabled || start.markdown !== markdown)) return null;
    const token = ++sequence.current;
    const valid = () => token === sequence.current && current.current.file === file &&
      current.current.path === path && current.current.saved === start.saved && current.current.expanded;
    try {
      if (file.path !== path) throw new Error();
      const snapshot = await readWorkspaceNote(view.app, file);
      if (!valid()) return null;
      if (snapshot.path !== path || snapshot.file !== file) throw new Error();
      if (snapshot.markdown !== start.markdown && workspaceNoteText(snapshot.markdown) !== workspaceNoteText(start.markdown)) {
        setRefresh({ file, base: start.saved, markdown: snapshot.markdown });
        setNotice(changedMessage);
        return null;
      }
      if (!item || current.current.disabled || current.current.markdown !== markdown) return null;
      assertNativeMarkdownViewsMatch(view.app, file, path, snapshot.markdown);
      setNotice('');
      return { file, path, line: item.line, lineNumber: item.lineNumber };
    } catch (error) {
      if (valid()) setNotice((error as { code?: string })?.code === 'native-editor'
        ? 'В заметке есть несохранённые правки. Сохраните их и выберите пункт заново.'
        : 'Не удалось прочитать заметку. Проверьте файл и откройте список заново.');
      return null;
    }
  };

  useEffect(() => {
    if (!expanded) return;
    const { vault } = view.app;
    const listener = vault.on('modify', changed => {
      if (changed === file) void read();
    });
    void read();
    return () => {
      ++sequence.current;
      vault.offref(listener);
    };
  }, [expanded, file, path, view]);

  const openSource = async (item: MeetingItem) => {
    const source = await read(item);
    if (!source || current.current.disabled) return;
    try {
      await view.app.workspace.getLeaf('tab').openFile(source.file, {
        active: true, eState: { line: source.lineNumber },
      });
    } catch {
      setNotice('Не удалось открыть заметку. Проверьте, что файл доступен.');
    }
  };

  if (!overview.total && !expanded) return null;
  return (
    <section className="kanban-past-meetings" data-past-meetings
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.isComposing || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        toggle.current?.focus({ preventScroll: true });
      }}>
      <button type="button" className="kanban-past-meetings__toggle" ref={toggle}
        data-workspace-note-action="past-meetings" aria-expanded={expanded} aria-controls={panelId}
        onClick={() => { setNotice(''); setExpanded(!expanded); }}>
        <span aria-hidden="true"><Icon name="lucide-calendar-days" /></span>
        {previous ? 'С прошлых встреч' : 'Все открытые'}
        <span className="kanban-past-meetings__count" data-past-meetings-count>{count}</span>
        <span aria-hidden="true"><Icon name={expanded ? 'lucide-chevron-up' : 'lucide-chevron-down'} /></span>
      </button>
      <div id={panelId} hidden={!expanded}>
        {expanded && <>
          <div className="kanban-past-meetings__scope" role="group" aria-label="Какие пункты показать">
            <button type="button" aria-pressed={previous} data-workspace-note-action="previous-meetings"
              onClick={() => changeScope('previous')}>С прошлых встреч</button>
            <button type="button" aria-pressed={!previous} data-workspace-note-action="all-open-tasks"
              onClick={() => changeScope('all')}>Все открытые</button>
          </div>
          <p className="kanban-past-meetings__hint">
            {previous && overview.dateCount > 1
              ? 'Пункты из разделов до ' + formatDate(overview.latest) + '. Даты взяты из заголовков.'
              : previous
                ? 'Для сравнения нужны две даты в заголовках, например 09.12.2026 и 16.12.2026.'
                : 'Открытые пункты всей заметки, включая разделы без даты.'}
          </p>
          <div role="status" className="kanban-past-meetings__status">
            {disabled ? 'Показана сохранённая версия. Переход и привязка доступны после сохранения черновика.' : notice}
          </div>
          {!count && (!previous || overview.dateCount > 1) &&
            <p className="kanban-past-meetings__empty">{previous
              ? 'В прошлых разделах нет открытых пунктов.' : 'В заметке нет открытых пунктов.'}</p>}
          <div className="kanban-past-meetings__groups" key={previous ? 'past' : 'all'}>
            {groups.map(group => (
              <section key={group.date} data-meeting-date={group.date}>
                <h4>{group.date
                  ? <time dateTime={group.date}>{formatDate(group.date)}</time>
                  : 'Без даты раздела'}</h4>
                <ul>
                  {group.items.map(item => (
                    <li key={item.lineNumber} data-meeting-line={item.lineNumber + 1}>
                      <button type="button" className="kanban-past-meetings__open"
                        data-workspace-note-action="open-meeting-source" disabled={disabled}
                        title="Открыть в заметке"
                        aria-label={'Открыть в заметке · ' + item.title + ' · строка ' + (item.lineNumber + 1)}
                        onClick={() => void openSource(item)}>
                        <span className="kanban-past-meetings__title" dir="auto">{item.title}</span>
                        <span className="kanban-past-meetings__source" dir="auto">
                          {item.heading && item.heading !== group.date && item.heading !== formatDate(group.date)
                            ? item.heading + ' · ' : ''}стр. {item.lineNumber + 1}
                        </span>
                      </button>
                      <PastMeetingAction file={file} path={path} line={item.line}
                        lineNumber={item.lineNumber} disabled={disabled} resolveSource={() => read(item)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>}
      </div>
    </section>
  );
}
