import update from 'immutability-helper';
import { useContext } from 'preact/compat';
import { Path } from 'src/dnd/types';
import { t } from 'src/lang/helpers';

import { KanbanContext } from '../context';
import { c } from '../helpers';
import { EditState, Lane, isEditing } from '../types';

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
      <div className={c('checkbox-wrapper')}>
        <div className={c('checkbox-label')}>{t('Mark cards in this list as complete')}</div>
        <div
          role="checkbox"
          aria-checked={lane.data.shouldMarkItemsComplete}
          aria-label={t('Mark cards in this list as complete')}
          tabIndex={0}
          onClick={toggleShouldMarkItemsComplete}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              toggleShouldMarkItemsComplete();
            }
          }}
          className={`checkbox-container ${lane.data.shouldMarkItemsComplete ? 'is-enabled' : ''}`}
        />
      </div>
    </div>
  );
}
