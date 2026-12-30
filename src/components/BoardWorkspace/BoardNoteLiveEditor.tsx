import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state';
import type { TransactionSpec, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { editorLivePreviewField } from 'obsidian';
import type { App, Component, Editor, HoverPopover } from 'obsidian';
import { useContext, useEffect, useLayoutEffect, useRef } from 'preact/compat';

import { isTasksQueryDateControl } from '../../helpers/workspaceNotePreview';
import { KanbanContext } from '../context';
import { meetingAnchorChange } from './meetingAnchorChange';
import { decorateWorkspaceTasksPreview } from './workspaceTasksPreview';

interface LiveEditorProps {
  markdown: string;
  sourcePath: string;
  label: string;
  visible: boolean;
  focusRequest: number;
  focusRequestPath: string;
  disabled: boolean;
  onChange(value: string): void;
  onUnavailable(): void;
}

interface EmbeddedEditor extends Component {
  cm: EditorView;
  editor: Editor;
  set(value: string): void;
  toggleSource(): void;
  destroy(): void;
  buildLocalExtensions(): Extension[];
  onUpdate(update: ViewUpdate, changed: boolean): void;
}

// Rendered embeds and query results have their own handlers which can write to
// other notes. Inline Live Preview checkboxes only change the editor document.
const EMBEDDED_CHECKBOX =
  '.cm-embed-block input[type="checkbox"], .markdown-embed input[type="checkbox"], ' +
  '.block-language-tasks input[type="checkbox"], .plugin-tasks-query-result input[type="checkbox"]';
const EMBEDDED_TASK_ACTION =
  `${EMBEDDED_CHECKBOX}, .tasks-edit, .tasks-add-update, .tasks-postpone, .tasks-more-actions`;

export function BoardNoteLiveEditor(props: LiveEditorProps) {
  const { markdown, sourcePath, label, visible, focusRequest, focusRequestPath, disabled } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const syncEditor = useRef<(value: string | undefined, locked: boolean) => void>();
  const showEditor = useRef<(show: boolean) => void>();
  const focusRequestRef = useRef(0);
  const pendingTaskFocusRef = useRef(false);
  const view = useContext(KanbanContext)?.view;
  latest.current = props;

  useEffect(() => {
    const host = hostRef.current;
    const Base = view?.plugin?.MarkdownEditor as
      | (new (app: App, container: HTMLElement, owner: unknown) => EmbeddedEditor)
      | undefined;
    if (!host) return;
    if (!view || !Base) {
      latest.current.onUnavailable();
      return;
    }

    const editable = new Compartment();
    const editability = (locked: boolean) => Prec.highest([
      EditorState.readOnly.of(locked),
      EditorView.editable.of(!locked),
      EditorView.contentAttributes.of({ contenteditable: String(!locked) }),
    ]);
    let locked = latest.current.disabled;
    let synchronizing = true;
    let hasDocument = false;
    let editor: EmbeddedEditor | undefined;

    const owner = {
      app: view.app,
      hoverPopover: null as HoverPopover | null,
      get file(): null { return null; },
      get path() { return hasDocument ? sourcePath : ''; },
      get editor() { return editor?.editor; },
      get editMode() { return editor; },
      getMode: () => 'source',
      showSearch: () => {},
      toggleMode: () => {},
      onMarkdownScroll: () => {},
      syncScroll: () => {},
      scroll: 0,
    };

    const releaseFocus = () => {
      if (view.activeEditor === owner) view.activeEditor = null;
      if (view.app.workspace.activeEditor === owner) view.app.workspace.activeEditor = null;
    };

    class WorkingNoteEditor extends Base {
      get path() {
        return hasDocument ? sourcePath : '';
      }

      updateBottomPadding() {}

      buildLocalExtensions() {
        return [
          ...super.buildLocalExtensions(),
          editable.of(editability(locked)),
          EditorView.contentAttributes.of({ 'aria-label': label, 'aria-multiline': 'true' }),
          Prec.highest(EditorView.domEventHandlers({
            focus: () => {
              if (!latest.current.visible) return;
              view.activeEditor = owner;
              view.app.workspace.activeEditor = owner;
            },
            blur: releaseFocus,
          })),
        ];
      }

      onUpdate(update: ViewUpdate, changed: boolean) {
        super.onUpdate(update, changed);
        if (update.docChanged && !synchronizing && latest.current.visible && !latest.current.disabled) {
          latest.current.onChange(update.state.doc.toString());
        }
      }
    }

    const blockEmbeddedWrite = (event: Event) => {
      const target = event.target as Element | null;
      const selector = latest.current.disabled
        ? `${EMBEDDED_TASK_ACTION}, input[type="checkbox"]`
        : EMBEDDED_TASK_ACTION;
      if (!target?.closest?.(selector) && !isTasksQueryDateControl(target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const eventTypes = ['click', 'contextmenu', 'change'] as const;
    for (const type of eventTypes) host.addEventListener(type, blockEmbeddedWrite, true);
    const disposeTasksPreview = decorateWorkspaceTasksPreview(host);

    const dispose = () => {
      syncEditor.current = undefined;
      showEditor.current = undefined;
      pendingTaskFocusRef.current = false;
      releaseFocus();
      for (const type of eventTypes) host.removeEventListener(type, blockEmbeddedWrite, true);
      disposeTasksPreview();
      try {
        if (editor) view.removeChild(editor);
      } finally {
        host.replaceChildren();
      }
    };

    try {
      const native = new WorkingNoteEditor(view.app, host, owner);
      editor = native;
      native.register(() => native.destroy());
      view.addChild(native);
      // Initialise without a file path so Obsidian does not restore the real
      // note's edit history into this independent draft.
      editor.set('');
      hasDocument = true;
      const cm = editor.cm;
      if (!cm.state.field(editorLivePreviewField, false)) editor.toggleSource();
      if (!cm.state.field(editorLivePreviewField, false)) {
        throw new Error('Live Preview is unavailable');
      }

      if (focusRequestRef.current !== latest.current.focusRequest) {
        focusRequestRef.current = latest.current.focusRequest;
        pendingTaskFocusRef.current = latest.current.focusRequestPath === sourcePath;
      }

      syncEditor.current = (value, nextLocked) => {
        if (latest.current.sourcePath !== sourcePath) return;
        // Keep the hidden editor mounted for its history. Only its lock needs to follow the draft.
        if (value === undefined && locked === nextLocked) return;
        const current = cm.state.doc.toString();
        if (value === undefined) value = current;
        if (current === value && locked === nextLocked) return;
        const changes: TransactionSpec = { annotations: Transaction.addToHistory.of(false) };
        const appendedTask = value !== current && value.startsWith(current) && value.endsWith('- [ ] ') &&
          (current.length > 0 || (pendingTaskFocusRef.current && value === '- [ ] '));
        if (current !== value) {
          changes.changes = appendedTask
            ? { from: current.length, insert: value.slice(current.length) }
            : meetingAnchorChange(current, value) ?? { from: 0, to: current.length, insert: value };
          if (appendedTask) changes.selection = { anchor: value.length };
        }
        if (locked !== nextLocked) {
          changes.effects = editable.reconfigure(editability(nextLocked));
          locked = nextLocked;
        }
        synchronizing = true;
        try {
          cm.dispatch(changes);
        } finally {
          synchronizing = false;
        }
        if (pendingTaskFocusRef.current && appendedTask && !nextLocked && latest.current.visible) {
          pendingTaskFocusRef.current = false;
          cm.focus();
        }
      };
      syncEditor.current(latest.current.visible ? latest.current.markdown : undefined, locked);
      synchronizing = false;
      showEditor.current = (show) => {
        if (show) {
          cm.requestMeasure();
        } else {
          if (cm.hasFocus) cm.contentDOM.blur();
          releaseFocus();
        }
      };
    } catch {
      dispose();
      latest.current.onUnavailable();
      return;
    }

    return dispose;
  }, [label, sourcePath, view]);

  useLayoutEffect(() => {
    if (focusRequestRef.current === focusRequest) return;
    focusRequestRef.current = focusRequest;
    pendingTaskFocusRef.current = focusRequestPath === sourcePath;
  }, [focusRequest, focusRequestPath, sourcePath]);

  useLayoutEffect(() => {
    syncEditor.current?.(visible ? markdown : undefined, disabled);
  }, [visible, markdown, disabled, sourcePath]);

  useEffect(() => {
    showEditor.current?.(visible);
  }, [visible, label, sourcePath, view]);

  return (
    <div
      ref={hostRef}
      hidden={!visible}
      className="kanban-plugin__workspace-note-live-editor"
      data-workspace-note-live-editor
      data-workspace-note-source={sourcePath}
    />
  );
}
