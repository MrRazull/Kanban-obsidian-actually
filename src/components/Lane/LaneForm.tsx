import { EditorView } from '@codemirror/view';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'preact/compat';
import useOnclickOutside from 'react-cool-onclickoutside';
import { t } from 'src/lang/helpers';
import { parseLaneTitle } from 'src/parsers/helpers/parser';

import { MarkdownEditor, allowNewLine } from '../Editor/MarkdownEditor';
import { KanbanContext } from '../context';
import { c, generateInstanceId } from '../helpers';
import { LaneTemplate } from '../types';
import { LaneCompletionToggle } from './LaneSettings';

interface LaneFormProps {
  onNewLane: () => void;
  closeLaneForm: () => void;
}

export function LaneForm({ onNewLane, closeLaneForm }: LaneFormProps) {
  const [shouldMarkAsComplete, setShouldMarkAsComplete] = useState(false);
  // MarkdownEditor binds Enter once. Read the current choice even from its initial callback.
  const completionChoice = useRef(shouldMarkAsComplete);
  useLayoutEffect(() => {
    completionChoice.current = shouldMarkAsComplete;
  }, [shouldMarkAsComplete]);
  const editorRef = useRef<EditorView>();
  const inputRef = useRef<HTMLTextAreaElement>();
  const clickOutsideRef = useOnclickOutside(() => closeLaneForm(), {
    ignoreClass: [c('ignore-click-outside'), 'mobile-toolbar', 'suggestion-container'],
  });

  const { boardModifiers, stateManager } = useContext(KanbanContext);

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  const createLane = useCallback(
    (cm: EditorView, title: string) => {
      boardModifiers.addLane({
        ...LaneTemplate,
        id: generateInstanceId(),
        children: [],
        data: {
          ...parseLaneTitle(title),
          shouldMarkItemsComplete: completionChoice.current,
        },
      });

      cm.dispatch({
        changes: {
          from: 0,
          to: cm.state.doc.length,
          insert: '',
        },
      });

      setShouldMarkAsComplete(false);
      onNewLane();
    },
    [onNewLane, setShouldMarkAsComplete, boardModifiers]
  );

  const editState = useMemo(() => ({ x: 0, y: 0 }), []);
  const onEnter = useCallback(
    (cm: EditorView, mod: boolean, shift: boolean) => {
      if (!allowNewLine(stateManager, mod, shift)) {
        createLane(cm, cm.state.doc.toString());
        return true;
      }
    },
    [createLane]
  );
  const onSubmit = useCallback(
    (cm: EditorView) => createLane(cm, cm.state.doc.toString()),
    [createLane]
  );

  return (
    <div ref={clickOutsideRef} className={c('lane-form-wrapper')}>
      <div className={c('lane-input-wrapper')}>
        <MarkdownEditor
          className={c('lane-input')}
          taskSuggestions={false}
          placeholder={t('Column name')}
          editorRef={editorRef}
          editState={editState}
          onEnter={onEnter}
          onEscape={closeLaneForm}
          onSubmit={onSubmit}
        />
      </div>
      <LaneCompletionToggle
        checked={shouldMarkAsComplete}
        onToggle={() => setShouldMarkAsComplete((checked) => !checked)}
      />
      <div className={c('lane-input-actions')}>
        <button
          type="button"
          className={c('lane-action-add')}
          aria-label={t('Add list')}
          onClick={() => {
            if (editorRef.current) {
              createLane(editorRef.current, editorRef.current.state.doc.toString());
            }
          }}
        >
          {t('Add list')}
        </button>
        <button
          type="button"
          className={c('lane-action-cancel')}
          aria-label={t('Cancel')}
          onClick={closeLaneForm}
        >
          {t('Cancel')}
        </button>
      </div>
    </div>
  );
}
