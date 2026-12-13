import type { App } from 'obsidian';
import { useState } from 'preact/compat';

import { t } from '../../lang/helpers';
import type { Item } from '../types';

interface LinkedTask {
  title: string;
  status: string;
  path: string;
  open(): Promise<boolean>;
}

interface TaskContext {
  before: LinkedTask[];
  after: LinkedTask[];
  unresolved: string[];
  inferredSchedule?: string;
}

interface TasksBridge {
  plugins?: { plugins?: { 'obsidian-tasks-plugin'?: { apiV1?: {
    getTaskContext?(path: string, line: string, blockId?: string): TaskContext | undefined;
  } } } };
}

/** Keep index lookups off the card render and typing paths. Refresh on each disclosure. */
export function CardTaskContext({ app, item, path }: { app: App; item: Item; path: string }) {
  const [context, setContext] = useState<TaskContext | null>();
  const [error, setError] = useState(false);
  const api = (app as TasksBridge).plugins?.plugins?.['obsidian-tasks-plugin']?.apiV1;
  if (typeof api?.getTaskContext !== 'function') return null;
  const { checkChar, titleRaw, blockId } = item.data;
  const line = '- [' + checkChar + '] ' + titleRaw.split(/\r?\n/, 1)[0];
  const renderLinks = (label: string, tasks: LinkedTask[]) => tasks.length > 0 && (
    <div className="kanban-plugin__workspace-linked-tasks">
      <strong>{label}</strong>
      {tasks.map((task, index) => (
        <button type="button" className="kanban-plugin__workspace-quiet" key={index}
          onClick={async () => {
            try { setError(!(await task.open())); } catch { setError(true); }
          }}
        >
          <span dir="auto">{task.title}</span>
          <small dir="auto">{task.status} · {task.path}</small>
        </button>
      ))}
    </div>
  );

  return (
    <details className="kanban-plugin__workspace-task-context" onToggle={(event) => {
      if (!event.currentTarget.open) return;
      setError(false);
      try { setContext(api.getTaskContext?.(path, line, blockId) ?? null); }
      catch { setContext(null); }
    }}>
      <summary>{t('Task dependencies and dates')}</summary>
      {context === null && <p role="status">{t('Could not identify this task in the Tasks index.')}</p>}
      {context && (
        <>
          {context.inferredSchedule && <p>{t('Scheduled from file name')} · {context.inferredSchedule}</p>}
          {renderLinks(t('What must be done first'), context.before)}
          {renderLinks(t('Tasks waiting for this one'), context.after)}
          {!!context.unresolved.length && <p>{t('Missing or ambiguous IDs')} · {context.unresolved.join(', ')}</p>}
          {!context.before.length && !context.after.length && !context.unresolved.length &&
            <p>{t('No dependencies')}</p>}
        </>
      )}
      {error && <p role="alert">{t('The linked task changed or is ambiguous.')}</p>}
    </details>
  );
}
