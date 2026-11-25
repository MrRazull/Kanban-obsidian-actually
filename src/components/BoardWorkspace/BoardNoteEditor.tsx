import { TFile } from 'obsidian';
import type { ComponentChild } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/compat';

import { workspaceNoteText } from '../../helpers/workspaceNotes';
import type { WorkspaceNoteSnapshot } from '../../helpers/workspaceNotes';
import { t } from '../../lang/helpers';
import { KanbanContext } from '../context';

const text = (key: string) => t(key as never) || key;

export interface BoardNoteConflict {
  key: string;
  reason: string;
  localText: string;
  localPath?: string;
  latestPath?: string;
  latestSnapshot?: WorkspaceNoteSnapshot;
  latestText?: string;
  latestMissing?: boolean;
}

export interface BoardNoteDraft {
  snapshot?: WorkspaceNoteSnapshot;
  textBeforeReconcile?: string;
  text: string;
  editing: boolean;
  loading: boolean;
  saving: boolean;
  status?: string;
  statusMessage?: string;
}

export interface BoardNoteDraftSummary {
  key: string;
  cardId: string;
  notePath: string;
  title: string;
  updatedAt: number;
  state: 'editing' | 'conflict' | 'orphaned';
}

export interface BoardNoteStatus {
  kind: string;
  message: string;
}

export interface BoardNoteFileChoice {
  path: string;
  file: TFile;
}

interface BoardNoteEditorProps {
  files: readonly BoardNoteFileChoice[];
  selectedPath: string;
  draft?: BoardNoteDraft;
  drafts: readonly BoardNoteDraftSummary[];
  conflict?: BoardNoteConflict;
  creationStatus?: BoardNoteStatus;
  isExpanded: boolean;
  previewText?: string;
  previewLoading?: boolean;
  onSelectFile(path: string): void;
  onCreate(): void;
  onEdit(file: TFile, path: string): void;
  onDraftChange(path: string, value: string): void;
  onSave(path: string): void;
  onCancel(path: string): void;
  onToggleExpanded(): void;
  onResumeDraft(key: string): void;
  onCopyDraft(key: string): void;
  onReadLatest(key: string): void;
  onCompare(key: string): void;
  onUseLatestAsBase(key: string, latest: WorkspaceNoteSnapshot): void;
  onAddTask(path: string): void;
  onBind(): void;
  onPreview(path: string): void;
}

const conflictMessages: Record<string, string> = {
  changed: 'The note changed after this draft was opened.',
  renamed: 'The note was renamed while this draft was open.',
  replaced: 'A different file now uses this path.',
  deleted: 'The note was deleted while this draft was open.',
  'native-editor': 'The note changed in the native editor while this draft was open.',
};

function draftStateLabel(state: BoardNoteDraftSummary['state']) {
  if (state === 'orphaned') return 'Unavailable';
  if (state === 'conflict') return 'Conflict';
  return 'Draft';
}

function SafeMarkdownPreview({ markdown }: { markdown: string }) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ComponentChild[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const marker = fence[1];
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`).test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <pre key={`code-${index}`}><code>{codeLines.join('\n')}</code></pre>
      );
      continue;
    }

    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const content = heading[2];
      if (level === 1) blocks.push(<h1 key={`heading-${index}`}>{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={`heading-${index}`}>{content}</h2>);
      else if (level === 3) blocks.push(<h3 key={`heading-${index}`}>{content}</h3>);
      else if (level === 4) blocks.push(<h4 key={`heading-${index}`}>{content}</h4>);
      else if (level === 5) blocks.push(<h5 key={`heading-${index}`}>{content}</h5>);
      else blocks.push(<h6 key={`heading-${index}`}>{content}</h6>);
      index += 1;
      continue;
    }

    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      blocks.push(<hr key={`rule-${index}`} />);
      index += 1;
      continue;
    }

    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const match = lines[index].match(/^\s*>\s?(.*)$/);
        if (!match) break;
        quoteLines.push(match[1]);
        index += 1;
      }
      blocks.push(<blockquote key={`quote-${index}`}><p>{quoteLines.join(' ')}</p></blockquote>);
      continue;
    }

    const task = line.match(/^\s*([-*+])\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      const taskItems: ComponentChild[] = [];
      while (index < lines.length) {
        const match = lines[index].match(/^\s*([-*+])\s+\[([ xX])\]\s+(.*)$/);
        if (!match) break;
        taskItems.push(
          <li key={`task-${index}`}>
            <span className="kanban-plugin__workspace-note-preview-checkbox" aria-hidden="true">
              {match[2].trim() ? '☑' : '☐'}
            </span>{' '}{match[3]}
          </li>
        );
        index += 1;
      }
      blocks.push(<ul className="kanban-plugin__workspace-note-preview-tasks" key={`tasks-${index}`}>{taskItems}</ul>);
      continue;
    }

    const list = line.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)(.*)$/);
    if (list) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: ComponentChild[] = [];
      while (index < lines.length) {
        const match = lines[index].match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)(.*)$/);
        if (!match || /^\s*[-*+]\s+\[[ xX]\]/.test(lines[index])) break;
        items.push(<li key={`list-${index}`}>{match[1]}</li>);
        index += 1;
      }
      blocks.push(ordered ? <ol key={`ol-${index}`}>{items}</ol> : <ul key={`ul-${index}`}>{items}</ul>);
      continue;
    }

    const paragraph = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index];
      if (
        !next.trim() ||
        /^\s*(?:`{3,}|~{3,})/.test(next) ||
        /^\s*#{1,6}\s+/.test(next) ||
        /^\s*>/.test(next) ||
        /^\s*(?:[-*_]\s*){3,}$/.test(next) ||
        /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(next)
      ) break;
      paragraph.push(next);
      index += 1;
    }
    blocks.push(<p key={`paragraph-${index}`}>{paragraph.join(' ')}</p>);
  }

  return <div className="kanban-plugin__workspace-note-safe-preview" dir="auto">{blocks}</div>;
}

export function BoardNoteDraftList({
  drafts,
  onResumeDraft,
  onCopyDraft,
}: Pick<BoardNoteEditorProps, 'drafts' | 'onResumeDraft' | 'onCopyDraft'>) {
  if (drafts.length === 0) return null;

  return (
    <section className="kanban-plugin__workspace-note-drafts" data-workspace-note-drafts>
      <h4>{text('Drafts to recover')}</h4>
      <ul>
        {drafts.map((savedDraft) => (
          <li
            key={savedDraft.key}
            data-workspace-note-draft-item
            data-draft-key={savedDraft.key}
            data-card-id={savedDraft.cardId}
            data-note-path={savedDraft.notePath}
          >
            <div className="kanban-plugin__workspace-note-draft-info">
              <strong>{savedDraft.title}</strong>
              <code>{savedDraft.notePath}</code>
              <small>{text(draftStateLabel(savedDraft.state))}</small>
            </div>
            <div className="kanban-plugin__workspace-note-actions">
              <button
                type="button"
                data-workspace-note-action="resume-draft"
                disabled={savedDraft.state === 'orphaned'}
                onClick={() => onResumeDraft(savedDraft.key)}
              >
                {text('Resume draft')}
              </button>
              <button
                type="button"
                data-workspace-note-action="copy-draft"
                onClick={() => onCopyDraft(savedDraft.key)}
              >
                {text('Copy draft')}
              </button>
            </div>
            {savedDraft.state === 'orphaned' && (
              <p>{text('The original card or note is unavailable. Copy the draft to recover its text.')}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function BoardNoteEditor({
  files,
  selectedPath,
  draft,
  drafts,
  conflict,
  creationStatus,
  isExpanded,
  previewText,
  previewLoading,
  onSelectFile,
  onCreate,
  onEdit,
  onDraftChange,
  onSave,
  onCancel,
  onToggleExpanded,
  onResumeDraft,
  onCopyDraft,
  onReadLatest,
  onCompare,
  onUseLatestAsBase,
  onAddTask,
  onBind,
  onPreview,
}: BoardNoteEditorProps) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const keyboardScope = useContext(KanbanContext)?.view.scope;
  const saveFromEditor = useRef<() => void>(() => {});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const focusStateRef = useRef({ path: '', editing: false });
  const [showQuickPreview, setShowQuickPreview] = useState(false);
  const [editorMode, setEditorMode] = useState<'markdown' | 'preview'>('markdown');
  const [comparedDraftKey, setComparedDraftKey] = useState('');
  const selectedChoice = files.find((choice) => choice.path === selectedPath);
  const hasUnsavedChanges = !!draft?.snapshot && draft.text !== workspaceNoteText(draft.snapshot.markdown);
  const isReconciling = draft?.textBeforeReconcile !== undefined && !!draft.snapshot && !conflict;
  const wouldReplaceLatest = isReconciling && hasUnsavedChanges && draft.text === draft.textBeforeReconcile;
  const isEditing = !!selectedChoice && !!draft?.editing;
  const isPreviewVisible = !!selectedChoice && (isEditing ? editorMode === 'preview' : showQuickPreview);
  const previewMarkdown = isEditing ? draft?.text : previewText;
  const previewIsQuick = !isEditing;
  const previewLines = previewMarkdown?.split(/\r?\n/) || [];
  const renderedPreview = previewIsQuick && previewLines.length > 14
    ? `${previewLines.slice(0, 14).join('\n')}\n…`
    : previewMarkdown;
  const isCompared = !!conflict && comparedDraftKey === conflict.key;
  const saveDisabled = !draft?.snapshot || draft.loading || draft.saving || !!conflict;
  saveFromEditor.current = () => {
    if (selectedChoice && !saveDisabled && !wouldReplaceLatest) onSave(selectedChoice.path);
  };

  useEffect(() => {
    const editor = editorRef.current;
    if (!keyboardScope || !editor || !isEditing || editorMode !== 'markdown') return;

    // Handle Mod+Enter before Obsidian's global keymap consumes it.
    const binding = keyboardScope.register(['Mod'], 'Enter', (event) => {
      if (
        event.target !== editor || editor.ownerDocument.activeElement !== editor ||
        event.isComposing || event.keyCode === 229
      ) return;
      saveFromEditor.current();
      return false;
    });
    return () => keyboardScope.unregister(binding);
  }, [keyboardScope, isEditing, editorMode, selectedPath]);

  useEffect(() => {
    if (isEditing && editorMode === 'markdown' && !draft?.loading) {
      editorRef.current?.focus({ preventScroll: true });
      editorRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [draft?.editing, draft?.loading, selectedPath, editorMode, isEditing]);

  useEffect(() => {
    const previous = focusStateRef.current;
    if (previous.path === selectedPath && previous.editing && !draft?.editing) {
      editButtonRef.current?.focus({ preventScroll: true });
    }
    focusStateRef.current = { path: selectedPath, editing: !!draft?.editing };
  }, [draft?.editing, selectedPath]);

  useEffect(() => {
    setShowQuickPreview(false);
    setEditorMode('markdown');
  }, [selectedPath]);

  const openPreview = () => {
    if (isEditing) {
      setEditorMode('preview');
      return;
    }
    const shouldOpen = !showQuickPreview;
    setShowQuickPreview(shouldOpen);
    if (shouldOpen && selectedPath) {
      onPreview(selectedPath);
    }
  };

  return (
    <section
      className={`kanban-plugin__workspace-card-note${isExpanded ? ' is-expanded' : ''}`}
      data-workspace-note
      data-note-path={selectedPath || undefined}
    >
      <header className="kanban-plugin__workspace-note-header">
        <div className="kanban-plugin__workspace-note-heading">
          <h3>{text('Working note')}</h3>
          {selectedChoice && (
            <p className="kanban-plugin__workspace-note-path" dir="auto">
              <strong>{selectedChoice.file.basename}</strong>
              <code>{selectedChoice.path}</code>
              {hasUnsavedChanges && <small>{text('Unsaved changes')}</small>}
              {!hasUnsavedChanges && draft?.status === 'saved' && <small>{text('Saved')}</small>}
            </p>
          )}
        </div>
        <div className="kanban-plugin__workspace-note-toolbar">
          <button
            type="button"
            data-workspace-note-action="bind"
            onClick={onBind}
          >
            {text('Bind an existing note')}
          </button>
          {selectedChoice && (
            <>
              <button
                type="button"
                data-workspace-note-action="add-task"
                disabled={draft?.loading || draft?.saving || draft?.status === 'orphaned'}
                onClick={() => onAddTask(selectedChoice.path)}
              >
                {text('Add task')}
              </button>
              <button
                type="button"
                data-workspace-note-action="toggle-expanded"
                aria-expanded={isExpanded}
                onClick={onToggleExpanded}
              >
                {text(isExpanded ? 'Collapse editor' : 'Expand editor')}
              </button>
            </>
          )}
        </div>
      </header>

      {files.length > 1 && (
        <label className="kanban-plugin__workspace-note-picker">
          <span>{text('Choose a note')}</span>
          <select
            value={selectedPath}
            data-workspace-note-action="select"
            onChange={(event) => onSelectFile((event.currentTarget as HTMLSelectElement).value)}
          >
            <option value="">{text('Select a note')}</option>
            {files.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
          </select>
        </label>
      )}

      {selectedChoice ? (
        <>
          {!isEditing && (
            <div className="kanban-plugin__workspace-note-actions">
              <button
                type="button"
                data-workspace-note-action="preview"
                aria-expanded={showQuickPreview}
                onClick={openPreview}
              >
                {text(showQuickPreview ? 'Hide preview' : 'Show preview')}
              </button>
              <button
                ref={editButtonRef}
                type="button"
                data-workspace-note-action="edit"
                disabled={draft?.loading || draft?.saving || draft?.status === 'orphaned'}
                onClick={() => onEdit(selectedChoice.file, selectedChoice.path)}
              >
                {text('Edit')}
              </button>
            </div>
          )}

          {isPreviewVisible && !isEditing && (
            <div className="kanban-plugin__workspace-note-preview" data-workspace-note-preview>
              {previewMarkdown === undefined && previewLoading ? (
                <p role="status">{text('Loading note…')}</p>
              ) : previewMarkdown === undefined ? (
                <p>{text('Note preview is unavailable.')}</p>
              ) : (
                <SafeMarkdownPreview markdown={renderedPreview || ''} />
              )}
              {previewIsQuick && renderedPreview !== previewMarkdown && (
                <small>{text('Preview shows the first 14 lines.')}</small>
              )}
            </div>
          )}

          {isEditing && (
            <>
              <div className="kanban-plugin__workspace-note-mode" role="tablist" aria-label={text('Note content')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorMode === 'markdown'}
                  data-workspace-note-action="markdown"
                  onClick={() => setEditorMode('markdown')}
                >
                  {text('Markdown')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorMode === 'preview'}
                  data-workspace-note-action="preview"
                  onClick={openPreview}
                >
                  {text('Preview')}
                </button>
              </div>

              <label className="kanban-plugin__workspace-note-editor-label" hidden={editorMode !== 'markdown'}>
                <span>{text('Note content')}</span>
                <textarea
                  ref={editorRef}
                  rows={12}
                  dir="auto"
                  data-workspace-note-editor
                  aria-label={text('Note content')}
                  value={draft?.text || ''}
                  disabled={draft?.loading || draft?.saving}
                  onInput={(event) => onDraftChange(selectedChoice.path, (event.currentTarget as HTMLTextAreaElement).value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
                      // Keep native textarea undo/redo local to the editor; do not trigger board undo.
                      event.stopPropagation();
                      return;
                    }
                    if (
                      event.key === 'Enter' &&
                      (event.ctrlKey || event.metaKey) &&
                      !event.isComposing &&
                      event.keyCode !== 229 &&
                      !event.defaultPrevented
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      saveFromEditor.current();
                    }
                  }}
                />
              </label>
              <div
                className="kanban-plugin__workspace-note-preview"
                data-workspace-note-preview
                hidden={editorMode !== 'preview'}
              >
                <SafeMarkdownPreview markdown={draft?.text || ''} />
              </div>

              {isReconciling && draft.snapshot && (
                <details className="kanban-plugin__workspace-note-merge-base" data-workspace-note-merge-base open>
                  <summary>{text('Latest version')}</summary>
                  <pre dir="auto">{workspaceNoteText(draft.snapshot.markdown)}</pre>
                </details>
              )}

              <div className="kanban-plugin__workspace-note-actions kanban-plugin__workspace-note-savebar">
                <button
                  type="button"
                  className="mod-cta"
                  data-workspace-note-action="save"
                  disabled={saveDisabled}
                  onClick={() => onSave(selectedChoice.path)}
                >
                  {text(draft?.saving ? 'Saving note…' : wouldReplaceLatest ? 'Replace note with draft' : 'Save')}
                </button>
                <button
                  type="button"
                  data-workspace-note-action="cancel"
                  disabled={draft?.saving}
                  onClick={() => onCancel(selectedChoice.path)}
                >
                  {text('Cancel')}
                </button>
              </div>
            </>
          )}
        </>
      ) : files.length === 0 ? (
        <div className="kanban-plugin__workspace-note-empty">
          <p className="kanban-plugin__workspace-note-hint">{text('No linked working note.')}</p>
          <button
            type="button"
            data-workspace-note-action="create"
            disabled={creationStatus?.kind === 'creating'}
            onClick={onCreate}
          >
            {text(creationStatus?.kind === 'creating' ? 'Creating note…' : 'Create note')}
          </button>
        </div>
      ) : (
        <p className="kanban-plugin__workspace-note-hint">{text('Select a note to edit.')}</p>
      )}

      {conflict && (
        <section className={`kanban-plugin__workspace-note-conflict${isCompared ? ' is-comparing' : ''}`} data-workspace-note-conflict={conflict.reason}>
          <div className="kanban-plugin__workspace-note-conflict-heading">
            <h4>{text(conflictMessages[conflict.reason] || 'The note changed after this draft was opened.')}</h4>
            <div className="kanban-plugin__workspace-note-actions">
              <button
                type="button"
                data-workspace-note-action="copy-draft"
                onClick={() => onCopyDraft(conflict.key)}
              >
                {text('Copy draft')}
              </button>
              <button
                type="button"
                data-workspace-note-action="read-latest"
                disabled={conflict.latestMissing}
                onClick={() => onReadLatest(conflict.key)}
              >
                {text('Read latest version')}
              </button>
              <button
                type="button"
                data-workspace-note-action="compare"
                disabled={conflict.latestMissing || conflict.latestText === undefined}
                aria-pressed={isCompared}
                onClick={() => {
                  setComparedDraftKey(isCompared ? '' : conflict.key);
                  onCompare(conflict.key);
                }}
              >
                {text('Compare versions')}
              </button>
              <button
                type="button"
                className="mod-cta"
                data-workspace-note-action="use-latest-as-base"
                disabled={!conflict.latestSnapshot}
                onClick={() => {
                  if (conflict.latestSnapshot) onUseLatestAsBase(conflict.key, conflict.latestSnapshot);
                }}
              >
                {text('Use latest as base')}
              </button>
            </div>
          </div>
          <div className="kanban-plugin__workspace-note-versions">
            <section data-workspace-note-version="local">
              <h5>{text('Local draft')}</h5>
              {(conflict.localPath || selectedPath) && <code dir="auto">{conflict.localPath || selectedPath}</code>}
              <pre dir="auto">{conflict.localText}</pre>
            </section>
            <section data-workspace-note-version="latest">
              <h5>{text('Latest version')}</h5>
              {conflict.latestPath && <code dir="auto">{conflict.latestPath}</code>}
              {conflict.latestMissing ? (
                <p>{text('The note is unavailable. Your draft is still here.')}</p>
              ) : typeof conflict.latestText === 'string' ? (
                <pre dir="auto">{conflict.latestText}</pre>
              ) : (
                <p>{text('The latest version is not loaded yet.')}</p>
              )}
            </section>
          </div>
        </section>
      )}

      <BoardNoteDraftList drafts={drafts} onResumeDraft={onResumeDraft} onCopyDraft={onCopyDraft} />

      {draft?.statusMessage && (
        <p
          role="status"
          aria-live="polite"
          data-workspace-note-status={draft.status || 'error'}
        >
          {draft.statusMessage}
        </p>
      )}
      {creationStatus && (
        <p
          role="status"
          aria-live="polite"
          data-workspace-note-status={creationStatus.kind}
        >
          {creationStatus.message}
        </p>
      )}
    </section>
  );
}
