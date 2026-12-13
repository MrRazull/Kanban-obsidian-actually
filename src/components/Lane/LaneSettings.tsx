import update from 'immutability-helper';
import { useContext, useMemo } from 'preact/compat';
import { Path } from 'src/dnd/types';
import { t } from 'src/lang/helpers';

import { KanbanContext } from '../context';
import { c, generateInstanceId } from '../helpers';
import { EditState, Lane, isEditing } from '../types';

export function LaneCompletionToggle({
  checked,
  onToggle,
}: {
  checked: boolean;
  onToggle: () => void;
}) {
  const hintId = useMemo(() => c('lane-completion-' + generateInstanceId()), []);
  const label = t('Mark cards in this list as complete');
  return (
    <div
      className={`${c('checkbox-wrapper')} ${c('lane-completion')}`}
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={hintId}
      tabIndex={0}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) onToggle();
        }
      }}
    >
      <div className={c('checkbox-label')}>
        {label}
        <span id={hintId} className={c('lane-completion-hint')}>
          {t('Archiving completed cards includes every card in this column, even unchecked cards.')}
        </span>
      </div>
      <span className={`checkbox-container ${checked ? 'is-enabled' : ''}`} aria-hidden="true" />
    </div>
  );
}

export interface LaneSettingsProps {
  lane: Lane;
  lanePath: Path;
  editState: EditState;
}

export function LaneSettings({ lane, lanePath, editState }: LaneSettingsProps) {
  const { boardModifiers } = useContext(KanbanContext);

  if (!isEditing(editState)) return null;

  const toggleShouldMarkItemsComplete = () =>
    boardModifiers.updateLane(
      lanePath,
      update(lane, {
        data: { $toggle: ['shouldMarkItemsComplete'] },
      })
    );

  return (
    <div className={c('lane-setting-wrapper')}>
      <LaneCompletionToggle
        checked={!!lane.data.shouldMarkItemsComplete}
        onToggle={toggleShouldMarkItemsComplete}
      />
    </div>
  );
}
