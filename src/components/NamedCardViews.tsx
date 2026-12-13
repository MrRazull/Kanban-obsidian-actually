import { Notice } from 'obsidian';
import { useContext, useRef, useState } from 'preact/compat';
import { KanbanView } from 'src/KanbanView';
import { StateManager } from 'src/StateManager';
import {
  NamedCardView,
  NamedCardViewPeriod,
  NamedCardViewScope,
  NamedCardViewStatus,
  createNamedCardViewId,
  resolveNamedCardViews,
  upsertNamedCardView,
} from 'src/helpers/namedCardViews';
import { normalizeTag } from 'src/helpers/cardFilters';
import { t } from 'src/lang/helpers';

import { CardFilterContext } from './context';
import { c } from './helpers';
import { Icon } from './Icon/Icon';

const SETTINGS_KEY = 'kanban-saved-views';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function rawDefinitions(value: unknown): unknown[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) ? value.slice() : null;
}

function removeDefinition(definitions: unknown[], id: string): unknown[] {
  return definitions.filter((candidate) => !isRecord(candidate) || candidate.id !== id);
}

export function NamedCardViewsBar({
  view,
  stateManager,
  compact = false,
}: {
  view: KanbanView;
  stateManager: StateManager;
  compact?: boolean;
}) {
  const context = useContext(CardFilterContext);
  const nameRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLSelectElement>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [targetScope, setTargetScope] = useState<NamedCardViewScope>('board');
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [status, setStatus] = useState<NamedCardViewStatus | ''>('');
  const [period, setPeriod] = useState<NamedCardViewPeriod | ''>('');

  const actionContent = (label: string, icon: string) => <><Icon name={icon} />{!compact && label}</>;
  const showEditor = () => {
    setIsEditorOpen(true);
    view.getWindow().requestAnimationFrame(() => nameRef.current?.focus());
  };
  const endEditor = () => {
    setIsEditorOpen(false);
    pickerRef.current?.focus();
  };

  const rawGlobal = view.plugin.settings[SETTINGS_KEY];
  const rawBoard = stateManager.state?.data?.settings?.[SETTINGS_KEY];
  const globalDefinitions = rawDefinitions(rawGlobal);
  const boardDefinitions = rawDefinitions(rawBoard);

  const targetDefinitions = targetScope === 'global' ? globalDefinitions : boardDefinitions;
  const canDelete = !!editingId && !!targetDefinitions?.some(
    (definition) => isRecord(definition) && definition.id === editingId
  );

  if (!context) return null;

  const selected = context.activeNamedView;
  const selectedIsUnavailable = context.activeNamedViewId !== null && (!selected || !selected.valid);

  const beginNew = () => {
    setEditingId(null);
    setTargetScope('board');
    setName('');
    setTag('');
    setStatus('');
    setPeriod('');
    showEditor();
  };

  const beginEdit = () => {
    if (!selected?.valid) return;
    setEditingId(selected.definition.id);
    setTargetScope(selected.scope);
    setName(selected.definition.name);
    setTag(selected.definition.conditions.tag || '');
    setStatus(selected.definition.conditions.status || '');
    setPeriod(selected.definition.conditions.period || '');
    showEditor();
  };

  const saveDefinition = async () => {
    const trimmedName = name.trim();
    const normalizedTag = normalizeTag(tag);
    if (!trimmedName || (tag.trim() && !normalizedTag)) {
      new Notice(t('Saved view could not be saved.'));
      return;
    }

    const existingDefinitions = targetScope === 'global' ? globalDefinitions : boardDefinitions;
    if (!existingDefinitions) {
      new Notice(t('Saved view could not be saved.'));
      return;
    }

    const definition: NamedCardView = {
      id: editingId || createNamedCardViewId(),
      name: trimmedName,
      conditions: {
        ...(normalizedTag ? { tag: normalizedTag } : {}),
        ...(status ? { status } : {}),
        ...(period ? { period } : {}),
      },
    };
    const next = upsertNamedCardView(existingDefinitions, definition);

    setIsSaving(true);
    try {
      if (next === existingDefinitions) {
        // Re-saving the same parameters must not write data.json or the board.
      } else if (targetScope === 'global') {
        const plugin = view.plugin as any;
        const previous = plugin.settings[SETTINGS_KEY];
        plugin.settings[SETTINGS_KEY] = next;
        try {
          await plugin.saveSettings();
        } catch (error) {
          plugin.settings[SETTINGS_KEY] = previous;
          throw error;
        }
        plugin.stateManagers?.forEach((manager: StateManager) => manager.forceRefresh());
      } else {
        const saved = await stateManager.updateViewSettings({
          [SETTINGS_KEY]: next,
        });
        if (!saved && JSON.stringify(boardDefinitions) !== JSON.stringify(next)) {
          new Notice(t('Saved view could not be saved.'));
          return;
        }
      }

      setEditingId(definition.id);
      context.setActiveNamedViewId(definition.id);
      endEditor();
      new Notice(t('Saved view saved.'));
    } catch (error) {
      console.error('[kanban] named view save failed', error);
      new Notice(t('Saved view could not be saved.'));
    } finally {
      setIsSaving(false);
    }
  };

  const deleteDefinition = async () => {
    if (!editingId || !targetDefinitions) return;
    const next = removeDefinition(targetDefinitions, editingId);

    setIsSaving(true);
    try {
      if (targetScope === 'global') {
        const plugin = view.plugin as any;
        const previous = plugin.settings[SETTINGS_KEY];
        plugin.settings[SETTINGS_KEY] = next;
        try {
          await plugin.saveSettings();
        } catch (error) {
          plugin.settings[SETTINGS_KEY] = previous;
          throw error;
        }
        plugin.stateManagers?.forEach((manager: StateManager) => manager.forceRefresh());
      } else {
        const saved = await stateManager.updateViewSettings({
          [SETTINGS_KEY]: next.length ? next : undefined,
        });
        if (!saved && JSON.stringify(targetDefinitions) !== JSON.stringify(next)) {
          new Notice(t('Saved view could not be saved.'));
          return;
        }
      }

      const remainingBoardDefinitions = targetScope === 'board'
        ? (next.length ? next : undefined)
        : rawBoard;
      const stillExists = resolveNamedCardViews(
        view.plugin.settings[SETTINGS_KEY],
        remainingBoardDefinitions
      ).some((entry) => entry.id === editingId);
      if (!stillExists) context.setActiveNamedViewId(null);
      endEditor();
      setEditingId(null);
      new Notice(t('Saved view deleted.'));
    } catch (error) {
      console.error('[kanban] named view delete failed', error);
      new Notice(t('Saved view could not be saved.'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <div className={c('card-filters')} role="group" aria-label={t('Saved views')}>
        <label>{t('Saved views')}
        <select
          ref={pickerRef}
          className={c('card-filter-preset')}
          aria-label={t('Saved views')}
          value={context.activeNamedViewId || ''}
          onChange={(event) => context.setActiveNamedViewId((event.target as HTMLSelectElement).value || null)}
        >
          <option value="">{t('Default view')}</option>
          {context.namedViews.map((entry) => (
            <option key={entry.key} value={entry.id || entry.key} disabled={!entry.valid}>
              {entry.name}{entry.scope === 'board' ? ` · ${t('This board')}` : ''}{!entry.valid ? ` · ${t('Unavailable')}` : ''}
            </option>
          ))}
          {selectedIsUnavailable && !context.namedViews.some((entry) => entry.id === context.activeNamedViewId) && (
            <option value={context.activeNamedViewId || ''} disabled>
              {context.activeNamedViewId} · {t('Unavailable')}
            </option>
          )}
        </select>
        </label>
        {!isEditorOpen && <button type="button" onClick={beginNew}
          className={compact ? c('toolbar-action') : undefined}
          aria-label={t('Create saved view')} title={t('Create saved view')}>
          {actionContent(t('New view'), 'lucide-bookmark-plus')}
        </button>}
        {!isEditorOpen && selected?.valid && <button type="button" onClick={beginEdit}
          className={compact ? c('toolbar-action') : undefined}
          aria-label={t('Edit selected view')} title={t('Edit selected view')}>
          {actionContent(t('Edit'), 'lucide-pencil')}
        </button>}
        {context.activeNamedViewId !== null && <button
          type="button"
          onClick={() => context.setActiveNamedViewId(null)}
          className={compact ? c('toolbar-action') : undefined}
          aria-label={t('Clear active view')} title={t('Clear active view')}
        >
          {actionContent(t('Clear active view'), 'lucide-rotate-ccw')}
        </button>}
        {context.activeNamedViewId !== null && (
          <span className={c('card-filter-count')} aria-live="polite">
            {`${context.visibleCards}/${context.totalCards}`}
          </span>
        )}
        {selectedIsUnavailable && (
          <span role="alert">{t('This saved view is invalid and cannot be applied.')}</span>
        )}
      </div>

      {isEditorOpen && (
        <div className={`${c('card-filters')} ${c('saved-view-editor')}`} role="group"
          aria-label={editingId ? t('Edit selected view') : t('New view')}
          onKeyDown={(event) => {
            if (isSaving || event.isComposing || event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            endEditor();
          }}>
          <label>
            {t('View name')}
            <input value={name} ref={nameRef} required onInput={(event) => setName((event.target as HTMLInputElement).value)} />
          </label>
          <label>
            {t('Filter by tag')}
            <input value={tag} onInput={(event) => setTag((event.target as HTMLInputElement).value)} list="kanban-saved-view-tags" />
            <datalist id="kanban-saved-view-tags">
              {(context.tags || []).map((value) => <option key={value} value={value} />)}
            </datalist>
          </label>
          <label>
            {t('Filter by status')}
            <select value={status} onChange={(event) => setStatus((event.target as HTMLSelectElement).value as NamedCardViewStatus | '')}>
              <option value="">{t('All')}</option>
              <option value="open">{t('Open')}</option>
              <option value="done">{t('Done')}</option>
              <option value="cancelled">{t('Cancelled')}</option>
            </select>
          </label>
          <label>
            {t('Period')}
            <select value={period} onChange={(event) => setPeriod((event.target as HTMLSelectElement).value as NamedCardViewPeriod | '')}>
              <option value="">{t('No period')}</option>
              <option value="today">{t('Today')}</option>
              <option value="overdue">{t('Overdue')}</option>
              <option value="this-week">{t('This week')}</option>
            </select>
          </label>
          <label>
            {t('Save to')}
            <select value={targetScope} onChange={(event) => setTargetScope((event.target as HTMLSelectElement).value as NamedCardViewScope)}>
              <option value="global">{t('Global settings')}</option>
              <option value="board">{t('This board')}</option>
            </select>
          </label>
          <button type="button" className="mod-cta" onClick={() => void saveDefinition()} disabled={isSaving || !name.trim()}>{t('Save view')}</button>
          <button type="button" onClick={endEditor} disabled={isSaving}>{t('Cancel')}</button>
          {canDelete && <button type="button" className={c('delete-view')} onClick={() => void deleteDefinition()} disabled={isSaving}>{t('Delete saved view')}</button>}
        </div>
      )}
    </>
  );
}
