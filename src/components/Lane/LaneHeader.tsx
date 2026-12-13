import update from 'immutability-helper';
import { Menu, moment } from 'obsidian';
import { memo } from 'preact/compat';
import { Dispatch, StateUpdater, useCallback, useContext, useEffect, useState } from 'preact/hooks';
import { useNestedEntityPath } from 'src/dnd/components/Droppable';
import { t } from 'src/lang/helpers';
import { parseLaneTitle } from 'src/parsers/helpers/parser';
import { collectCancelledSymbols, collectDoneSymbols, getCheckCharKind } from 'src/helpers/taskStatus';
import { getTasksPluginSettings } from 'src/parsers/helpers/inlineMetadata';

import { getDropAction } from '../Editor/helpers';
import { GripIcon } from '../Icon/GripIcon';
import { Icon } from '../Icon/Icon';
import { CardFilterContext, KanbanContext } from '../context';
import { c } from '../helpers';
import { EditState, EditingState, Lane, isEditing } from '../types';
import { countOverdueCards, formatOverdueLabel, getCardDueDateISO, isActiveCard } from './laneVisibility';
import { ConfirmAction, useSettingsMenu } from './LaneMenu';
import { LaneSettings } from './LaneSettings';
import { LaneLimitCounter, LaneTitle } from './LaneTitle';

interface LaneHeaderProps {
  lane: Lane;
  laneIndex: number;
  bindHandle: (el: HTMLElement) => void;
  setIsItemInputVisible?: Dispatch<StateUpdater<EditState>>;
  isCollapsed: boolean;
  toggleIsCollapsed: () => void;
}

interface LaneButtonProps {
  settingsMenu: Menu;
  editState: EditState;
  setEditState: Dispatch<StateUpdater<EditState>>;
  setIsItemInputVisible?: Dispatch<StateUpdater<EditState>>;
}

function LaneButtons({
  settingsMenu,
  editState,
  setEditState,
  setIsItemInputVisible,
}: LaneButtonProps) {
  const { stateManager } = useContext(KanbanContext);
  return (
    <div className={c('lane-settings-button-wrapper')}>
      {isEditing(editState) ? (
        <a
          onClick={() => setEditState(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setEditState(null);
            }
          }}
          role="button"
          tabIndex={0}
          aria-label={t('Close')}
          className={`${c('lane-settings-button')} is-enabled clickable-icon`}
        >
          <Icon name="lucide-x" />
        </a>
      ) : (
        <>
          {setIsItemInputVisible && (
            <a
              aria-label={t('Add a card')}
              className={`${c('lane-settings-button')} clickable-icon`}
              onClick={() => setIsItemInputVisible({ x: 0, y: 0 })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setIsItemInputVisible({ x: 0, y: 0 });
                }
              }}
              role="button"
              tabIndex={0}
              onDragOver={(e) => {
                if (getDropAction(stateManager, e.dataTransfer)) {
                  setIsItemInputVisible({ x: 0, y: 0 });
                }
              }}
            >
              <Icon name="lucide-plus-circle" />
            </a>
          )}
          <a
            aria-label={t('More options')}
            className={`${c('lane-settings-button')} clickable-icon`}
            role="button"
            tabIndex={0}
            onClick={(e) => {
              settingsMenu.showAtMouseEvent(e);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                settingsMenu.showAtPosition({ x: rect.left, y: rect.bottom });
              }
            }}
          >
            <Icon name="lucide-more-vertical" />
          </a>
        </>
      )}
    </div>
  );
}

export const LaneHeader = memo(function LaneHeader({
  lane,
  laneIndex,
  bindHandle,
  setIsItemInputVisible,
  isCollapsed,
  toggleIsCollapsed,
}: LaneHeaderProps) {
  const [editState, setEditState] = useState<EditState>(EditingState.cancel);
  const lanePath = useNestedEntityPath(laneIndex);

  const context = useContext(KanbanContext);
  const { boardModifiers, stateManager } = context;
  const cardFilter = useContext(CardFilterContext);
  const workflowUi = !!(context as typeof context & { workflowUi?: boolean })?.workflowUi;

  // W2: «просрочено N» в шапке лейна. Только отображение — ни одна карточка
  // и ни один байт доски от этого не меняется (D31, D41).
  const overdueEnabled = stateManager.useSetting('lane-overdue-counter');
  const overdueThreshold = stateManager.useSetting('lane-overdue-threshold-days') ?? 0;
  const taskSettings = getTasksPluginSettings(stateManager.app)?.statusSettings ?? null;
  const done = collectDoneSymbols(taskSettings);
  const cancelled = collectCancelledSymbols(taskSettings);
  const overdueCards = overdueEnabled ? lane.children.map((item) => {
    const source = item.data.taskBinding ? cardFilter?.boundRow?.(item) : undefined;
    const checkChar = source?.status ?? item.data.checkChar;
    return {
      checked: item.data.checked, checkChar,
      completed: getCheckCharKind(checkChar, done, cancelled) !== 'open',
      dateISO: getCardDueDateISO(source?.title ?? item.data.titleRaw, item.data.metadata.date?.format('YYYY-MM-DD')),
    };
  }) : [];
  const overdueCount = overdueEnabled
    ? countOverdueCards(
        overdueCards,
        moment().format('YYYY-MM-DD'),
        overdueThreshold
      )
    : 0;
  const workflowMatches =
    !stateManager.getSetting('hide-card-count') && cardFilter?.isActive
    ? lane.children.reduce((count, item) => count + Number(cardFilter.matches(item)), 0)
    : null;

  const { settingsMenu, confirmAction, setConfirmAction } = useSettingsMenu({
    setEditState,
    path: lanePath,
    lane,
  });

  useEffect(() => {
    if (lane.data.forceEditMode) {
      setEditState(null);
    }
  }, [lane.data.forceEditMode]);

  const onLaneTitleChange = useCallback(
    (str: string) => {
      const { title, maxItems } = parseLaneTitle(str);
      boardModifiers.updateLane(
        lanePath,
        update(lane, {
          data: {
            title: { $set: title },
            maxItems: { $set: maxItems },
          },
        })
      );
    },
    [boardModifiers, lane, lanePath]
  );

  const onDoubleClick = useCallback(
    (e: MouseEvent) => {
      !isCollapsed && setEditState({ x: e.clientX, y: e.clientY });
    },
    [isCollapsed, setEditState]
  );

  return (
    <>
      <div
        // eslint-disable-next-line react/no-unknown-property
        onDblClick={onDoubleClick}
        className={`${c('lane-header-wrapper')}${overdueEnabled ? ` ${c('lane-header-has-overdue')}` : ''}`}
      >
        <div className={c('lane-grip')} ref={bindHandle}>
          <GripIcon />
        </div>

        <div
          role="button"
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? t('Expand list') : t('Collapse list')}
          tabIndex={0}
          onClick={toggleIsCollapsed}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              toggleIsCollapsed();
            }
          }}
          className={c('lane-collapse')}
        >
          <Icon name="chevron-down" />
        </div>

        <LaneTitle
          id={lane.id}
          editState={editState}
          maxItems={lane.data.maxItems}
          onChange={onLaneTitleChange}
          setEditState={setEditState}
          title={lane.data.title}
        />

        <LaneLimitCounter
          editState={editState}
          itemCount={lane.children.length}
          matches={workflowUi ? null : workflowMatches}
          maxItems={lane.data.maxItems}
        />

        {overdueEnabled && (
          <span className="kanban-w2-overdue" data-empty={overdueCount === 0 ? 'true' : undefined}>
            {formatOverdueLabel(overdueCount, t('overdue {count}'))}
            {' · ' + t('due dates {dated}/{total}')
              .replace('{dated}', String(overdueCards.filter(card => isActiveCard(card) && card.dateISO).length))
              .replace('{total}', String(overdueCards.filter(isActiveCard).length))}
          </span>
        )}

        <LaneButtons
          editState={editState}
          setEditState={setEditState}
          setIsItemInputVisible={setIsItemInputVisible}
          settingsMenu={settingsMenu}
        />
      </div>

      {workflowUi && (workflowMatches !== null || lane.data.shouldMarkItemsComplete) && (
        <div className={c('lane-workflow-status')}>
          {workflowMatches !== null && (
            <span
              className={c('lane-workflow-match-count')}
              data-workflow-match-count={workflowMatches}
              data-workflow-total-count={lane.children.length}
            >
              {t('Matches: {matches} · total: {total}')
                .replace('{matches}', String(workflowMatches))
                .replace('{total}', String(lane.children.length))}
            </span>
          )}
          {lane.data.shouldMarkItemsComplete && (
            <span className={c('lane-workflow-completion-rule')} data-workflow-lane-completion="true">
              {t('Dragging a card here can complete its task')}
            </span>
          )}
        </div>
      )}

      <LaneSettings editState={editState} lane={lane} lanePath={lanePath} />

      {confirmAction && (
        <ConfirmAction
          lane={lane}
          action={confirmAction}
          onAction={() => {
            switch (confirmAction) {
              case 'archive':
                boardModifiers.archiveLane(lanePath);
                break;
              case 'archive-items':
                boardModifiers.archiveLaneItems(lanePath);
                break;
              case 'archive-completed-items':
                boardModifiers.archiveCompletedLaneItems(lanePath);
                break;
              case 'delete':
                boardModifiers.deleteEntity(lanePath);
                break;
            }

            setConfirmAction(null);
          }}
          cancel={() => setConfirmAction(null)}
        />
      )}
    </>
  );
});
