import { useContext, useEffect, useState } from 'preact/compat';
import type { BulkCardAction } from 'src/helpers/bulkCards';
import { t } from 'src/lang/helpers';

import { BulkCardSelectionContext, KanbanContext } from './context';
import type { Item, Lane } from './types';
import { Icon } from './Icon/Icon';

export function countHiddenSelectedCardIds(
  selectedIds: ReadonlySet<string>,
  visibleIds: ReadonlySet<string>
): number {
  let visibleSelectedCount = 0;
  selectedIds.forEach((itemId) => {
    if (visibleIds.has(itemId)) visibleSelectedCount += 1;
  });
  return selectedIds.size - visibleSelectedCount;
}

export function BulkCardSelectionControl({
  item,
  showLabel = false,
}: {
  item: Item;
  showLabel?: boolean;
}) {
  const selection = useContext(BulkCardSelectionContext);
  const workflowUi = useContext(KanbanContext)?.workflowUi === true;
  if (!selection?.active) return null;

  const selected = selection.selectedIds.has(item.id);
  const stopPropagation = (event: Event) => event.stopPropagation();
  return (
    <span
      className="kanban-w2-bulk-card-control kanban-workflow-bulk-card-control"
      onClick={stopPropagation}
    >
      <input
        type="checkbox"
        className="kanban-w2-bulk-card-checkbox"
        checked={selected}
        aria-label={`${t('Select card')}: ${item.data.title}`}
        onPointerDown={stopPropagation}
        onMouseDown={stopPropagation}
        onKeyDown={stopPropagation}
        onChange={(event) => {
          event.stopPropagation();
          selection.toggle(item.id);
        }}
      />
      {showLabel && workflowUi && (
        <span className="kanban-workflow-bulk-card-label" aria-hidden="true">
          {t('Select card')}
        </span>
      )}
      {showLabel && workflowUi && selected && (
        <span className="kanban-workflow-selected-label" aria-hidden="true">
          {t('Selected')}
        </span>
      )}
    </span>
  );
}

export interface BulkCardSelectionBarProps {
  compact?: boolean;
  active: boolean;
  selectedCount: number;
  hiddenSelectedCount: number;
  lanes: Lane[];
  busy: boolean;
  canAddToAgenda: boolean;
  onModeChange: (active: boolean) => void;
  onClear: () => void;
  onAction: (action: BulkCardAction) => void;
  onAddToAgenda: () => void;
}

export function BulkCardSelectionBar({
  compact = false,
  active,
  selectedCount,
  hiddenSelectedCount,
  lanes,
  busy,
  canAddToAgenda,
  onModeChange,
  onClear,
  onAction,
  onAddToAgenda,
}: BulkCardSelectionBarProps) {
  const [targetLaneId, setTargetLaneId] = useState(lanes[0]?.id || '');
  const workflowUi = useContext(KanbanContext)?.workflowUi === true;

  useEffect(() => {
    if (!lanes.some((lane) => lane.id === targetLaneId)) {
      setTargetLaneId(lanes[0]?.id || '');
    }
  }, [lanes, targetLaneId]);

  const laneTitleCounts = new Map<string, number>();
  lanes.forEach((lane) => {
    laneTitleCounts.set(lane.data.title, (laneTitleCounts.get(lane.data.title) || 0) + 1);
  });
  const laneTitleSeen = new Map<string, number>();

  return (
    <div className="kanban-w2-bulk-selection" role="toolbar" aria-label={t('Card selection')}>
      {!active ? (
        <button type="button" onClick={() => onModeChange(true)} disabled={busy}
          className={compact ? 'kanban-plugin__toolbar-action' : undefined}
          aria-label={t('Select cards')} title={t('Select cards')}>
          {compact ? <Icon name="lucide-square-check" /> : t('Select cards')}
        </button>
      ) : (
        <>
          <span className="kanban-w2-bulk-selection-count" aria-live="polite">
            {selectedCount} {t('Selected cards')}
            <span className="kanban-w2-bulk-selection-hidden">
              {` | ${hiddenSelectedCount} ${t('Hidden selected')}`}
            </span>
          </span>
          {workflowUi && (
            <span className="kanban-workflow-bulk-status-hint">
              {t('Moving cards keeps their task status')}
            </span>
          )}
          {workflowUi && canAddToAgenda && (
            <button
              type="button"
              data-workspace-action="add-selected-to-agenda"
              disabled={busy}
              onClick={onAddToAgenda}
            >
              {t('Add to agenda')}
            </button>
          )}
          <label className="kanban-w2-bulk-lane-label">
            <span>{t('Move to lane')}</span>
            <select
              value={targetLaneId}
              disabled={busy || lanes.length === 0}
              onChange={(event) => setTargetLaneId((event.target as HTMLSelectElement).value)}
            >
              {lanes.map((lane) => {
                const seen = (laneTitleSeen.get(lane.data.title) || 0) + 1;
                laneTitleSeen.set(lane.data.title, seen);
                const title = (laneTitleCounts.get(lane.data.title) || 0) > 1
                  ? `${lane.data.title} (${seen})`
                  : lane.data.title;
                return <option key={lane.id} value={lane.id}>{title}</option>;
              })}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || selectedCount === 0 || !targetLaneId}
            onClick={() => onAction({ kind: 'move', laneId: targetLaneId })}
          >
            {t('Move selected')}
          </button>
          <button
            type="button"
            disabled={busy || selectedCount === 0}
            onClick={() => onAction({ kind: 'archive' })}
          >
            {t('Archive selected')}
          </button>
          <button type="button" disabled={busy || selectedCount === 0} onClick={onClear}>
            {t('Clear selection')}
          </button>
          <button type="button" disabled={busy} onClick={() => onModeChange(false)}>
            {t('Exit selection mode')}
          </button>
        </>
      )}
    </div>
  );
}
