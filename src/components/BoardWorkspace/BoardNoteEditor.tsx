import { MarkdownRenderer as ObsidianMarkdownRenderer, MarkdownRenderChild } from 'obsidian';
import type { TFile } from 'obsidian';
import { h } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/compat';

import { workspaceNoteText } from '../../helpers/workspaceNotes';
import type { WorkspaceNoteSnapshot } from '../../helpers/workspaceNotes';
import { isTasksQueryDateControl, parseWorkspaceNotePreview } from '../../helpers/workspaceNotePreview';
import { t } from '../../lang/helpers';
import { KanbanContext } from '../context';
import { Icon } from '../Icon/Icon';
import { BoardNoteLiveEditor } from './BoardNoteLiveEditor';
import { PastMeetings } from './PastMeetings';
import { decorateWorkspaceTasksPreview } from './workspaceTasksPreview';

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
  state: 'editing' | 'conflict' | 'orphaned' | 'error';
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
  editorId?: string;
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
  onClose(path: string): void;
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
  if (state === 'error') return 'Could not save';
  return 'Draft';
}

const MUTATING_TASK_CONTROL_SELECTOR =
  '.task-list-item-checkbox, .tasks-edit, .tasks-add-update, .tasks-postpone, .tasks-more-actions';

function getEventTargetElement(target: EventTarget | null): Element | undefined {
  const node = target as Node | null;
  if (!node || typeof node.nodeType !== 'number') return undefined;
  if (node.nodeType === 1) return node as Element;
  if (node.nodeType === 3 || node.nodeType === 4) return (node as CharacterData).parentElement ?? undefined;
  return undefined;
}

function preventTaskPreviewMutation(event: Event): void {
  const target = getEventTargetElement(event.target);
  if (!target?.closest(MUTATING_TASK_CONTROL_SELECTOR) && !isTasksQueryDateControl(target)) return;

  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function markTaskCheckboxesReadOnly(root: ParentNode): void {
  const rootNode = root as Node;
  const controls = [
    ...(rootNode.nodeType === 1 && (root as Element).matches('.task-list-item-checkbox') ? [root as Element] : []),
    ...Array.from(root.querySelectorAll('.task-list-item-checkbox')),
  ];

  controls.forEach((control) => {
    if (control.tagName !== 'INPUT' || (control as HTMLInputElement).type !== 'checkbox') return;
    const checkbox = control as HTMLInputElement;
    checkbox.disabled = true;
    checkbox.setAttribute('aria-readonly', 'true');
  });
}

function SafeMarkdownPreview({ markdown }: { markdown: string }) {
  const blocks = parseWorkspaceNotePreview(markdown).map((block, index) => {
    switch (block.kind) {
      case 'heading':
        return h(`h${block.level}`, { key: index }, block.text);
      case 'rule':
        return <hr key={index} />;
      case 'code':
        return <pre key={index}><code>{block.text}</code></pre>;
      case 'quote':
        return <blockquote key={index}><p>{block.text}</p></blockquote>;
      case 'tasks':
        return (
          <ul className="kanban-plugin__workspace-note-preview-tasks" key={index}>
            {block.items.map(({ checked, text: label }, itemIndex) => (
              <li key={itemIndex}>
                <span className="kanban-plugin__workspace-note-preview-checkbox" aria-hidden="true">
                  {checked ? '☑' : '☐'}
                </span>{' '}{label}
              </li>
            ))}
          </ul>
        );
      case 'list': {
        const List = block.ordered ? 'ol' : 'ul';
        return <List key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</List>;
      }
      case 'paragraph':
        return <p key={index}>{block.text}</p>;
    }
  });

  return <div className="kanban-plugin__workspace-note-safe-preview" dir="auto">{blocks}</div>;
}

function NativeMarkdownPreview({ markdown, sourcePath }: { markdown: string; sourcePath: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const view = useContext(KanbanContext)?.view;
  const [renderFailed, setRenderFailed] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let active = true;
    setRenderFailed(false);

    const ownerDocument = host.ownerDocument;
    const container = ownerDocument.createElement('div');
    container.className = 'kanban-plugin__workspace-note-native-preview markdown-preview-view markdown-rendered';
    container.dir = 'auto';
    container.setAttribute('data-workspace-note-rendered', '');
    container.setAttribute('data-workspace-note-source', sourcePath);
    host.appendChild(container);

    if (!view || !sourcePath) {
      setRenderFailed(true);
      return () => {
        active = false;
        container.remove();
      };
    }

    const renderChild = new MarkdownRenderChild(container);
    view.addChild(renderChild);
    let childRemoved = false;
    const disposeRender = () => {
      if (!childRemoved) {
        childRemoved = true;
        try {
          view.removeChild(renderChild);
        } finally {
          container.remove();
        }
      } else {
        container.remove();
      }
    };
    const failRender = () => {
      active = false;
      try {
        disposeRender();
      } finally {
        setRenderFailed(true);
      }
    };

    renderChild.registerDomEvent(container, 'click', preventTaskPreviewMutation, { capture: true });
    renderChild.registerDomEvent(container, 'contextmenu', preventTaskPreviewMutation, { capture: true });
    renderChild.registerDomEvent(container, 'change', preventTaskPreviewMutation, { capture: true });
    renderChild.register(decorateWorkspaceTasksPreview(container));

    const MutationObserverClass = ownerDocument.defaultView?.MutationObserver;
    const observer = MutationObserverClass
      ? new MutationObserverClass((records) => {
        records.forEach((record) => {
          record.addedNodes.forEach((node) => {
            if (node.nodeType === 1 || node.nodeType === 11) {
              markTaskCheckboxesReadOnly(node as ParentNode);
            }
          });
        });
      })
      : undefined;
    observer?.observe(container, { childList: true, subtree: true });
    renderChild.register(() => observer?.disconnect());

    try {
      void ObsidianMarkdownRenderer.render(view.app, markdown, container, sourcePath, renderChild)
        .then(() => {
          if (!active) return;
          markTaskCheckboxesReadOnly(container);
        })
        .catch(() => {
          if (!active) return;
          failRender();
        });
    } catch {
      failRender();
    }

    return () => {
      active = false;
      disposeRender();
    };
  }, [markdown, sourcePath, view]);

  return (
    <>
      <div ref={hostRef} className="kanban-plugin__workspace-note-native-host" />
      {renderFailed && (
        <div className="kanban-plugin__workspace-note-preview-fallback">
          <SafeMarkdownPreview markdown={markdown} />
          <p role="status">{text('A simplified view of the note is shown.')}</p>
        </div>
      )}
    </>
  );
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
  editorId = 'kanban-working-note',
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
  onClose,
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
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const focusStateRef = useRef({ path: '', editing: false });
  const focusMarkdownRef = useRef(false);
  const [showQuickPreview, setShowQuickPreview] = useState(false);
  const [editorMode, setEditorMode] = useState<'markdown' | 'live'>('live');
  const [focusLiveEditorRequest, setFocusLiveEditorRequest] = useState({ sequence: 0, path: '' });
  const [liveEditorUnavailable, setLiveEditorUnavailable] = useState(false);
  const [comparedDraftKey, setComparedDraftKey] = useState('');
  const selectedChoice = files.find((choice) => choice.path === selectedPath);
  const savedSource = draft?.snapshot && draft.snapshot.path === selectedPath &&
    draft.snapshot.file === selectedChoice?.file ? draft.snapshot.markdown : previewText;
  const hasUnsavedChanges = !!draft?.snapshot && draft.text !== workspaceNoteText(draft.snapshot.markdown);
  const isReconciling = draft?.textBeforeReconcile !== undefined && !!draft.snapshot && !conflict;
  const wouldReplaceLatest = isReconciling && hasUnsavedChanges;
  const isEditing = !!selectedChoice && !!draft?.editing;
  const noteState = conflict ? { kind: 'paused', label: 'Autosave paused' }
    : draft?.status === 'error' && draft.snapshot ? { kind: 'error', label: 'Could not save' }
    : draft?.saving || (isEditing && hasUnsavedChanges && !isReconciling) ? { kind: 'saving', label: 'Saving note…' }
    : hasUnsavedChanges ? { kind: 'draft', label: 'Unsaved changes' }
    : draft?.snapshot || draft?.status === 'saved' ? { kind: 'saved', label: 'Saved' }
    : undefined;
  const isCompared = !!conflict && comparedDraftKey === conflict.key;
  const saveDisabled = !draft?.snapshot || draft.loading || draft.saving || !!conflict;
  const failedToLoad = draft?.status === 'error' && draft.statusMessage === text('Could not load the note.');

  useEffect(() => {
    if (focusMarkdownRef.current && isEditing && editorMode === 'markdown' && !draft?.loading) {
      focusMarkdownRef.current = false;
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
    setLiveEditorUnavailable(false);
    setEditorMode('live');
    focusMarkdownRef.current = false;
  }, [selectedPath]);

  useEffect(() => {
    if (isEditing) setShowQuickPreview(false);
  }, [isEditing]);

  const openPreview = () => {
    if (isEditing) {
      setLiveEditorUnavailable(false);
      setEditorMode('live');
      return;
    }
    const shouldOpen = !showQuickPreview;
    setShowQuickPreview(shouldOpen);
    if (shouldOpen && selectedPath) {
      onPreview(selectedPath);
    }
  };

  const resumeDraft = (key: string) => {
    setLiveEditorUnavailable(false);
    setEditorMode('live');
    onResumeDraft(key);
  };

  const closeMore = (menu: HTMLDetailsElement | null) => {
    if (!menu?.open) return;
    menu.open = false;
    menu.querySelector('summary')?.focus({ preventScroll: true });
  };
  const editorTabId = editorId + '-mode-';
  const editorPanelId = editorId + '-panel-';

  return (
    <section
      className={`kanban-plugin__workspace-card-note${isExpanded ? ' is-expanded' : ''}`}
      data-workspace-note
      data-note-path={selectedPath || undefined}
    >
      <header className="kanban-plugin__workspace-note-header">
        <div className="kanban-plugin__workspace-note-heading">
          <h3>
            {text('Working note')}
            {selectedChoice && noteState && (
              <small data-workspace-note-state={noteState.kind} role="status">
                {text(noteState.label)}
              </small>
            )}
          </h3>
          {selectedChoice && (
            <p className="kanban-plugin__workspace-note-path" dir="auto" title={selectedChoice.path}>
              <span aria-hidden="true"><Icon name="lucide-file-text" /></span>
              <strong>{selectedChoice.file.basename}</strong>
            </p>
          )}
        </div>
        <div className="kanban-plugin__workspace-note-toolbar">
          {!selectedChoice && files.length > 0 && (
            <button type="button" data-workspace-note-action="bind" onClick={onBind}>
              <span aria-hidden="true"><Icon name="lucide-link" /></span>{text('Link note')}
            </button>
          )}
          {selectedChoice && (
            <>
              <button
                type="button"
                data-workspace-note-action="add-task"
                disabled={draft?.loading || draft?.saving || draft?.status === 'orphaned'}
                onClick={() => {
                  if (!isEditing) {
                    setLiveEditorUnavailable(false);
                    setEditorMode('live');
                  }
                  if (!isEditing || editorMode === 'live') {
                    setFocusLiveEditorRequest((request) => ({
                      sequence: request.sequence + 1,
                      path: selectedChoice.path,
                    }));
                  }
                  onAddTask(selectedChoice.path);
                }}
              >
                <span aria-hidden="true"><Icon name="lucide-plus" /></span>{text('Add task')}
              </button>
              <button
                type="button"
                data-workspace-note-action="toggle-expanded"
                aria-expanded={isExpanded}
                aria-label={text(isExpanded ? 'Collapse editor' : 'Expand editor')}
                title={text(isExpanded ? 'Collapse editor' : 'Expand editor')}
                onClick={onToggleExpanded}
              >
                <span aria-hidden="true"><Icon name={isExpanded ? 'lucide-minimize-2' : 'lucide-maximize-2'} /></span>
              </button>
              <details key={selectedChoice.path} className="kanban-plugin__workspace-note-more"
                onFocusOut={(event) => {
                  const next = event.relatedTarget as Node | null;
                  if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false;
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || event.isComposing || !event.currentTarget.open) return;
                  event.preventDefault();
                  event.stopPropagation();
                  closeMore(event.currentTarget);
                }}
              >
                <summary title={text('More note actions')} aria-label={text('More note actions')}>
                  <span aria-hidden="true"><Icon name="lucide-ellipsis" /></span>
                </summary>
                <div className="kanban-plugin__workspace-note-options">
                  <code dir="auto">{selectedChoice.path}</code>
                  <button type="button" data-workspace-note-action="bind"
                    onClick={(event) => {
                      closeMore(event.currentTarget.closest('details'));
                      onBind();
                    }}
                  ><span aria-hidden="true"><Icon name="lucide-link" /></span>{text('Link note')}</button>
                  {isEditing && <button type="button" data-workspace-note-action="close-editor"
                    onClick={(event) => {
                      closeMore(event?.currentTarget.closest('details'));
                      onClose(selectedChoice.path);
                      if (isExpanded) onToggleExpanded();
                    }}
                  ><span aria-hidden="true"><Icon name="lucide-x" /></span>{text('Close editor')}</button>}
                </div>
              </details>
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
          {savedSource !== undefined && (
            <PastMeetings key={selectedChoice.path} file={selectedChoice.file} path={selectedChoice.path}
              panelId={editorId + '-past-meetings'} saved={savedSource}
              disabled={!!conflict || !!draft?.loading || !!draft?.saving || draft?.status === 'error' ||
                draft?.status === 'orphaned' || isReconciling || hasUnsavedChanges} />
          )}
          {!isEditing && (
            <div className="kanban-plugin__workspace-note-actions">
              <button
                type="button"
                data-workspace-note-action="preview"
                aria-expanded={showQuickPreview}
                onClick={openPreview}
              >
                {text(showQuickPreview ? 'Hide preview' : 'Preview')}
              </button>
              <button
                ref={editButtonRef}
                type="button"
                data-workspace-note-action={failedToLoad ? 'retry-load' : 'edit'}
                disabled={draft?.loading || draft?.saving || draft?.status === 'orphaned'}
                onClick={() => {
                  setLiveEditorUnavailable(false);
                  setEditorMode('live');
                  onEdit(selectedChoice.file, selectedChoice.path);
                }}
              >
                {text(failedToLoad ? 'Retry loading note' : 'Edit')}
              </button>
            </div>
          )}

          {showQuickPreview && !isEditing && (
            <div className="kanban-plugin__workspace-note-preview" data-workspace-note-preview>
              {previewText === undefined && previewLoading ? (
                <p role="status">{text('Loading note…')}</p>
              ) : previewText === undefined ? (
                <p>{text('Note preview is unavailable.')}</p>
              ) : (
                <NativeMarkdownPreview markdown={previewText} sourcePath={selectedChoice.file.path} />
              )}
            </div>
          )}

          {isEditing && (
            <>
              <div className="kanban-plugin__workspace-note-mode" role="tablist" aria-label={text('Note content')}
                onKeyDown={(event) => {
                  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const mode = event.key === 'Home' ? 'live' : event.key === 'End' ? 'markdown'
                    : editorMode === 'live' ? 'markdown' : 'live';
                  focusMarkdownRef.current = false;
                  if (mode === 'live') setLiveEditorUnavailable(false);
                  setEditorMode(mode);
                  event.currentTarget.querySelector<HTMLButtonElement>('[data-mode="' + mode + '"]')?.focus();
                }}
              >
                <button
                  type="button"
                  role="tab"
                  id={editorTabId + 'live'}
                  aria-controls={editorPanelId + 'live'}
                  tabIndex={editorMode === 'live' ? 0 : -1}
                  aria-selected={editorMode === 'live'}
                  data-mode="live"
                  data-workspace-note-action="preview"
                  onClick={openPreview}
                >
                  {text('Rendered view')}
                </button>
                <button
                  type="button"
                  role="tab"
                  id={editorTabId + 'markdown'}
                  aria-controls={editorPanelId + 'markdown'}
                  tabIndex={editorMode === 'markdown' ? 0 : -1}
                  aria-selected={editorMode === 'markdown'}
                  data-mode="markdown"
                  data-workspace-note-action="markdown"
                  onClick={() => {
                    focusMarkdownRef.current = true;
                    setEditorMode('markdown');
                    if (editorMode === 'markdown') editorRef.current?.focus();
                  }}
                >
                  {text('Markdown')}
                </button>
              </div>

              {liveEditorUnavailable && (
                <p className="kanban-plugin__workspace-note-live-editor-status" role="status">
                  {text('Live editing is unavailable. Continue in Markdown.')}
                </p>
              )}

              <div role="tabpanel" className="kanban-plugin__workspace-note-panel" id={editorPanelId + 'markdown'}
                aria-labelledby={editorTabId + 'markdown'} hidden={editorMode !== 'markdown'}>
              <label className="kanban-plugin__workspace-note-editor-label">
                <textarea
                  ref={editorRef}
                  rows={12}
                  dir="auto"
                  data-workspace-note-editor
                  aria-label={text('Note content')}
                  value={draft?.text || ''}
                  disabled={draft?.loading || draft?.status === 'orphaned'}
                  onInput={(event) => onDraftChange(selectedChoice.path, (event.currentTarget as HTMLTextAreaElement).value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
                      // Keep native textarea undo/redo local to the editor; do not trigger board undo.
                      event.stopPropagation();
                      return;
                    }
                  }}
                />
              </label>
              </div>
              <div role="tabpanel" className="kanban-plugin__workspace-note-panel" id={editorPanelId + 'live'}
                aria-labelledby={editorTabId + 'live'} hidden={editorMode !== 'live'}>
              {!liveEditorUnavailable && !draft?.loading && (
                <BoardNoteLiveEditor
                  markdown={draft?.text || ''}
                  sourcePath={selectedChoice.file.path}
                  label={text('Rendered view')}
                  visible={editorMode === 'live'}
                  focusRequest={focusLiveEditorRequest.sequence}
                  focusRequestPath={focusLiveEditorRequest.path}
                  disabled={draft?.status === 'orphaned'}
                  onChange={(value) => onDraftChange(selectedChoice.path, value)}
                  onUnavailable={() => {
                    setLiveEditorUnavailable(true);
                    setEditorMode('markdown');
                  }}
                />
              )}
              </div>

              {isReconciling && draft.snapshot && (
                <details className="kanban-plugin__workspace-note-merge-base" data-workspace-note-merge-base open>
                  <summary>{text('Latest version')}</summary>
                  <pre dir="auto">{workspaceNoteText(draft.snapshot.markdown)}</pre>
                </details>
              )}

              <div className="kanban-plugin__workspace-note-actions kanban-plugin__workspace-note-editor-footer">
                {wouldReplaceLatest && (
                  <button
                    type="button"
                    className="mod-cta"
                    data-workspace-note-action="replace-note-with-draft"
                    disabled={saveDisabled}
                    onClick={() => onSave(selectedChoice.path)}
                  >
                    {text('Replace note with draft')}
                  </button>
                )}
                {draft?.status === 'error' && draft.snapshot && isEditing && !failedToLoad && (
                  <button
                    type="button"
                    data-workspace-note-action="retry-save"
                    disabled={saveDisabled}
                    onClick={() => onSave(selectedChoice.path)}
                  >
                    {text('Retry save')}
                  </button>
                )}
                {draft?.status === 'error' && draft.snapshot && isEditing &&
                  draft.statusMessage === text('Could not load the note.') && (
                    <button
                      type="button"
                      data-workspace-note-action="retry-load"
                      disabled={draft.loading || draft.saving}
                      onClick={() => onEdit(selectedChoice.file, selectedChoice.path)}
                    >
                      {text('Retry loading note')}
                    </button>
                  )}

              </div>
            </>
          )}
        </>
      ) : files.length === 0 ? (
        <div className="kanban-plugin__workspace-note-empty">
          <p className="kanban-plugin__workspace-note-hint">{text('No linked working note.')}</p>
          <div className="kanban-plugin__workspace-note-actions">
          <button
            type="button"
            className="kanban-plugin__workspace-primary"
            data-workspace-note-action="create"
            disabled={creationStatus?.kind === 'creating'}
            onClick={onCreate}
          >
            <span aria-hidden="true"><Icon name="lucide-plus" /></span>{text(creationStatus?.kind === 'creating' ? 'Creating note…' : 'Create note')}
          </button>
          <button type="button" data-workspace-note-action="bind" disabled={creationStatus?.kind === 'creating'} onClick={onBind}>
            <span aria-hidden="true"><Icon name="lucide-link" /></span>{text('Link note')}
          </button>
          </div>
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

      <BoardNoteDraftList drafts={drafts} onResumeDraft={resumeDraft} onCopyDraft={onCopyDraft} />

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
