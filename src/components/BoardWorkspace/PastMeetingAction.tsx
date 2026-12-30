import { Notice, type TFile } from 'obsidian';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/compat';

import { taskId } from '../../features/taskBindingSource';
import { hasWorkspaceNoteDraft } from '../../helpers/linkCardToNote';
import { assertNativeMarkdownViewsMatch, workspaceNoteText } from '../../helpers/workspaceNotes';
import { KanbanContext } from '../context';
import { findWorkspaceNoteDraftByFile, upsertWorkspaceNoteDraft } from './workspaceNoteDrafts';

interface Source {
  file: TFile;
  path: string;
  line: string;
  lineNumber: number;
}

interface Props extends Source {
  disabled: boolean;
  resolveSource(): Promise<Source | null>;
}

export function PastMeetingAction({ file, path, line, lineNumber, disabled, resolveSource }: Props) {
  const { view, stateManager } = useContext(KanbanContext);
  const links = view.plugin.taskBindings;
  const board = stateManager.file;
  const app = view.app;
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState(() => links.canOpen(path, line));
  const current = useRef({ file, path, line, lineNumber, disabled });
  current.current = { file, path, line, lineNumber, disabled };
  useLayoutEffect(() => () => {
    current.current.disabled = true;
  }, []);

  useEffect(() => {
    const blockId = taskId(line);
    const refresh = () => setLinked(links.canOpen(path, line));
    refresh();
    if (blockId) return links.store.index.observe({ path, blockId }, refresh);
  }, [links, path, line]);

  const activate = async () => {
    if (disabled || busy) return;
    setBusy(true);
    try {
      const source = await resolveSource();
      if (!source || file !== source.file || source.line !== line || source.path !== path ||
          source.lineNumber !== lineNumber) return;
      await links.store.ready();
      const isCurrent = () => {
        const now = current.current;
        return !now.disabled && now.file === file && now.path === path && now.line === line &&
          now.lineNumber === lineNumber;
      };
      if (!isCurrent()) return;
      if (linked || links.canOpen(path, line)) {
        const opened = await links.open(path, line);
        if (opened === false) {
          new Notice('Не удалось открыть карточку. Проверьте блок в заметке и архив доски.');
        }
        return;
      }

      const draftNow = () => findWorkspaceNoteDraftByFile(app, board, file);
      await links.link(path, line, lineNumber, {
        file,
        preferredBoard: board.path,
        beforeWrite(markdown) {
          const draft = draftNow();
          if (!isCurrent() || hasWorkspaceNoteDraft(app, file) ||
              draft?.saving || draft?.loading || draft?.textBeforeReconcile !== undefined ||
              draft?.status === 'conflict' || draft?.status === 'orphaned' ||
              (draft?.snapshot && (draft.snapshot.markdown !== markdown ||
                draft.text !== workspaceNoteText(markdown)))) {
            throw new Error('В рабочей заметке есть изменения. Сверьте текст перед привязкой.');
          }
          try { assertNativeMarkdownViewsMatch(app, file, path, markdown); }
          catch { throw new Error('Сохраните изменения в редакторе заметки перед привязкой.'); }
        },
        onAnchored(before, after) {
          // Keep the clean live editor in sync. Never replace a draft typed during a write.
          const draft = draftNow();
          if (!draft?.snapshot || draft.saving || draft.loading || draft.textBeforeReconcile !== undefined ||
              draft.status === 'conflict' || draft.status === 'orphaned' || draft.file.path !== path ||
              draft.snapshot.markdown !== before || draft.text !== workspaceNoteText(before)) return;
          upsertWorkspaceNoteDraft(app, board, {
            ...draft,
            snapshot: { file, path, markdown: after },
            text: workspaceNoteText(after),
          });
        },
      });
    } catch {
      new Notice('Не удалось проверить источник задачи. Обновите список и повторите попытку.');
    } finally { setBusy(false); }
  };

  const label = linked ? 'Открыть карточку' : 'Связать с доской';
  return (
    <button
      type="button"
      className="kanban-past-meeting-bind"
      data-workspace-note-action="bind-meeting-task"
      data-linked={String(linked)}
      aria-label={label + ' · ' + path + ' · строка ' + (lineNumber + 1)}
      title={disabled ? 'Сначала сохраните рабочую заметку' : label}
      disabled={busy || disabled}
      onClick={() => void activate()}
    >
      {label}
    </button>
  );
}
