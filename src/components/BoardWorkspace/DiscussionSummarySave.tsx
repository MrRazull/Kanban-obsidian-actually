import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { useEffect, useRef, useState } from 'preact/compat';
import type { ComponentChildren } from 'preact';
import { Icon } from '../Icon/Icon';

import { hasWorkspaceNoteDraft, isWorkspaceNote, NotePickerModal } from '../../helpers/linkCardToNote';
import { isEndInsideOpenCodeOrComment } from '../../helpers/noteBlocks';
import {
  hasKanbanFrontmatter,
  readWorkspaceNote,
  workspaceNoteText,
  WorkspaceNoteError,
  writeWorkspaceNote,
} from '../../helpers/workspaceNotes';
import { t } from '../../lang/helpers';
import { appendDiscussionSummary } from './discussionSummaryMarkdown';

interface DiscussionSummarySaveProps {
  app: App;
  board: TFile;
  summary: string;
  linkedNotes: TFile[];
  destination?: SummaryDestination;
  disabled?: boolean;
  children?: ComponentChildren;
}

type NoteTarget = { file: TFile; path: string };
type Choice = NoteTarget | 'new' | null;
export interface SummaryDestination {
  choice?: Choice;
  noteName?: string;
}
type Feedback = { kind: 'saved'; path: string; summary: string } | { kind: 'error'; key: string };

const text = (key: string) => t(key as never) || key;
const unavailable = 'The selected note is no longer available. Choose it again.';
const draftOpen = 'Save or discard the open note draft before saving the summary.';
const changed = 'The note changed. Check it before retrying.';
const invalidName = 'Enter a valid note name.';
const alreadyExists = 'A note with that name already exists.';
const saveFailed = 'Could not save the summary. Your summary is still here.';

class SummarySaveError extends Error {}

function validNoteName(input: string): string | undefined {
  const name = input.trim().replace(/\.md$/i, '').trimEnd();
  if (!name || /[<>:"/\\|?*#^\[\]\u0000-\u001f]|\.$/.test(name) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) return undefined;
  return name;
}

function resolveError(error: unknown): string {
  if (error instanceof SummarySaveError) return error.message;
  if (error instanceof WorkspaceNoteError) return error.code === 'unavailable' ? unavailable : changed;
  return saveFailed;
}

export function DiscussionSummarySave({
  children, app, board, summary, linkedNotes, destination, disabled = false,
}: DiscussionSummarySaveProps) {
  const [choice, setChoice] = useState<Choice | undefined>(destination?.choice);
  const [noteName, setNoteName] = useState(destination?.noteName ?? '');
  const [feedback, setFeedback] = useState<Feedback>();
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  const picker = useRef<NotePickerModal>();
  const nameInput = useRef<HTMLInputElement>(null);
  const savedStatus = useRef<HTMLParagraphElement>(null);

  const targetIsLive = (target: NoteTarget) =>
    target.file !== board &&
    target.file.path === target.path &&
    app.vault.getAbstractFileByPath(target.path) === target.file &&
    isWorkspaceNote(app, board, target.file);

  const onlyLinked = linkedNotes.length === 1 ? linkedNotes[0] : undefined;
  useEffect(() => {
    if (!disabled && onlyLinked) {
      const target = { file: onlyLinked, path: onlyLinked.path };
      if (targetIsLive(target)) setChoice((current) => current === undefined ? target : current);
    }
  }, [app, board, disabled, onlyLinked]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      picker.current?.close();
      picker.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (choice === 'new' && destination?.choice !== 'new') nameInput.current?.focus();
    if (destination) {
      destination.choice = choice;
      destination.noteName = noteName;
    }
  }, [choice, destination, noteName]);

  const name = validNoteName(noteName);
  const parent = board.parent;
  const newPath = parent && name ? `${parent.isRoot() ? '' : `${parent.path}/`}${name}.md` : undefined;
  const enabled = !disabled && !!summary.trim() && !saving && !picking;

  const chooseNote = () => {
    if (!enabled || picker.current || busy.current) return;
    const candidates = app.vault.getMarkdownFiles().filter((file) => targetIsLive({ file, path: file.path }));
    const finish = (file?: TFile) => {
      if (!mounted.current || picker.current !== modal) return;
      picker.current = undefined;
      setPicking(false);
      if (file) {
        setChoice({ file, path: file.path });
        setFeedback(undefined);
      }
    };
    const modal = new NotePickerModal(app, finish, candidates, () => finish());
    picker.current = modal;
    setPicking(true);
    try {
      modal.open();
    } catch {
      finish();
      setFeedback({ kind: 'error', key: 'Could not open the note picker.' });
    }
  };

  const save = async () => {
    if (!enabled || !choice || busy.current) return;
    busy.current = true;
    setSaving(true);
    setFeedback(undefined);
    const boardPath = board.path;
    const assertBoard = () => {
      if (board.path !== boardPath || app.vault.getAbstractFileByPath(boardPath) !== board) {
        throw new SummarySaveError(unavailable);
      }
    };

    try {
      assertBoard();
      let savedPath: string;
      if (choice === 'new') {
        if (!newPath) throw new SummarySaveError(invalidName);
        const markdown = summary.trim();
        if (hasKanbanFrontmatter(markdown)) throw new SummarySaveError(saveFailed);
        if (app.vault.getAbstractFileByPath(newPath)) throw new SummarySaveError(alreadyExists);
        const file = await app.vault.create(newPath, markdown);
        if (file.path !== newPath || app.vault.getAbstractFileByPath(newPath) !== file) {
          throw new SummarySaveError(unavailable);
        }
        savedPath = newPath;
        if (mounted.current) setChoice({ file, path: savedPath });
      } else {
        const assertDestination = () => {
          assertBoard();
          if (!targetIsLive(choice)) throw new SummarySaveError(unavailable);
          if (hasWorkspaceNoteDraft(app, choice.file)) throw new SummarySaveError(draftOpen);
        };
        assertDestination();
        const snapshot = await readWorkspaceNote(app, choice.file);
        assertDestination();
        const next = appendDiscussionSummary(snapshot.markdown, summary);
        if (next !== snapshot.markdown) {
          if (isEndInsideOpenCodeOrComment(workspaceNoteText(snapshot.markdown))) {
            throw new SummarySaveError('The note ends inside a code block or comment.');
          }
          await writeWorkspaceNote(app, snapshot, next, assertDestination);
        }
        savedPath = snapshot.path;
      }

      if (mounted.current) setFeedback({ kind: 'saved', path: savedPath, summary });
    } catch (error) {
      if (mounted.current) setFeedback({ kind: 'error', key: resolveError(error) });
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const choose = (next: Choice) => {
    setChoice(next);
    setFeedback(undefined);
  };
  const saved = feedback?.kind === 'saved' && feedback.summary === summary ? feedback : undefined;
  const pendingPath = choice && choice !== 'new' ? choice.path : newPath;

  useEffect(() => {
    const status = savedStatus.current;
    if (saved && status && status.ownerDocument.activeElement === status.ownerDocument.body) {
      status.focus({ preventScroll: true });
    }
  }, [saved]);

  return (
    <div className="kanban-plugin__workspace-summary-note-actions">
      <div className="kanban-plugin__workspace-actions">
        <button
          type="button"
          className={choice ? undefined : 'kanban-plugin__workspace-primary'}
          data-workspace-action="choose-summary-note"
          disabled={!enabled}
          onClick={chooseNote}
        >
          <span aria-hidden="true"><Icon name="lucide-folder-open" /></span>
          {text(choice ? 'Choose another summary note' : 'Save summary to a note…')}
        </button>
        <button type="button" data-workspace-action="choose-new-summary-note" disabled={!enabled || !parent}
          title={text('Create separate note')} aria-pressed={choice === 'new'} onClick={() => choose('new')}
        >
          <span aria-hidden="true"><Icon name="lucide-plus" /></span>{text('New note')}
        </button>
        {children}
      </div>
      {choice === 'new' && (
        <label>
          {text('Summary note name')}
          <input ref={nameInput} type="text" data-workspace-summary-name value={noteName} disabled={!enabled}
            aria-invalid={!!noteName.trim() && !name}
            onInput={(event) => {
              setNoteName(event.currentTarget.value);
              setFeedback(undefined);
            }}
          />
        </label>
      )}
      {choice === 'new' && !!noteName.trim() && !name && (
        <p className="kanban-plugin__workspace-hint" role="status">{text('Enter a valid note name.')}</p>
      )}
      {pendingPath && choice && !saved && (
        <p className="kanban-plugin__workspace-hint" data-workspace-summary-target>
          {text(choice === 'new' ? 'Create summary note at {path}' : 'Save summary to {path}').replace('{path}', pendingPath)}
        </p>
      )}
      {choice && !saved && (
        <div className="kanban-plugin__workspace-actions">
          <button type="button" className="kanban-plugin__workspace-primary"
            data-workspace-action={choice === 'new' ? 'create-summary-note' : 'save-summary-to-note'}
            data-note-path={pendingPath}
            disabled={!enabled || !pendingPath}
            onClick={() => { void save(); }}
          >
            {saving ? text('Saving note…') : text(choice === 'new' ? 'Create note and save summary' : 'Save summary')}
          </button>
          <button type="button" data-workspace-action="cancel-summary-note" disabled={!enabled} onClick={() => choose(null)}>
            {text('Cancel')}
          </button>
        </div>
      )}
      {saved && (
        <p ref={savedStatus} tabIndex={-1} className="kanban-plugin__workspace-hint" role="status" data-workspace-summary-result="saved">
          {text('Summary saved to {path}').replace('{path}', saved.path)}
        </p>
      )}
      {feedback?.kind === 'error' && <p className="kanban-plugin__workspace-hint" role="alert" data-workspace-summary-result="error">{text(feedback.key)}</p>}
    </div>
  );
}
