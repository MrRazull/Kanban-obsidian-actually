import update from 'immutability-helper';
import { JSX, createPortal, render, unmountComponentAtNode } from 'preact/compat';
import { Dispatch, StateUpdater, useContext, useEffect, useRef, useState } from 'preact/hooks';

import { Icon } from '../components/Icon/Icon';
import { c, generateInstanceId, noop, useIMEInputProps } from '../components/helpers';
import { DataTypes, MetadataSetting, MetadataSettingTemplate } from '../components/types';
import { DndContext } from '../dnd/components/DndContext';
import { DragOverlay } from '../dnd/components/DragOverlay';
import { Droppable } from '../dnd/components/Droppable';
import { DndScope } from '../dnd/components/Scope';
import { SortPlaceholder } from '../dnd/components/SortPlaceholder';
import { Sortable } from '../dnd/components/Sortable';
import { DndManagerContext } from '../dnd/components/context';
import { useDragHandle } from '../dnd/managers/DragManager';
import { Entity } from '../dnd/types';
import { getParentBodyElement, getParentWindow } from '../dnd/util/getWindow';
import { t } from '../lang/helpers';

interface ItemProps {
  itemIndex: number;
  isStatic?: boolean;
  item: MetadataSetting;
  deleteKey: () => void;
  toggleShouldHideLabel: () => void;
  toggleContainsMarkdown: () => void;
  updateKey: (value: string) => void;
  updateLabel: (value: string) => void;
}

function Item({
  isStatic,
  itemIndex,
  item,
  toggleShouldHideLabel,
  toggleContainsMarkdown,
  deleteKey,
  updateKey,
  updateLabel,
}: ItemProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const dragHandleRef = useRef<HTMLDivElement>(null);

  const bindHandle = useDragHandle(measureRef, dragHandleRef);

  const body = (
    <div className={c('setting-controls-wrapper')}>
      <div className={c('setting-input-wrapper')}>
        <div>
          <div className={c('setting-item-label')}>{t('Metadata key')}</div>
          <input
            type="text"
            aria-label={t('Metadata key')}
            value={item.data.metadataKey}
            onChange={(e) => updateKey((e.target as HTMLInputElement).value)}
          />
        </div>
        <div>
          <div className={c('setting-item-label')}>{t('Display label')}</div>
          <input
            type="text"
            aria-label={t('Display label')}
            value={item.data.label}
            onChange={(e) => updateLabel((e.target as HTMLInputElement).value)}
          />
        </div>
      </div>
      <div className={c('setting-toggle-wrapper')}>
        <div
          role="checkbox"
          tabIndex={isStatic ? -1 : 0}
          aria-checked={!!item.data.shouldHideLabel}
          onClick={toggleShouldHideLabel}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              if (!e.repeat) toggleShouldHideLabel();
            }
          }}
        >
          <span
            className={`checkbox-container ${item.data.shouldHideLabel ? 'is-enabled' : ''}`}
            aria-hidden="true"
          />
          <span className={c('setting-item-label')}>{t('Hide label')}</span>
        </div>
        <div
          role="checkbox"
          tabIndex={isStatic ? -1 : 0}
          aria-checked={!!item.data.containsMarkdown}
          onClick={toggleContainsMarkdown}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              if (!e.repeat) toggleContainsMarkdown();
            }
          }}
        >
          <span
            className={`checkbox-container ${item.data.containsMarkdown ? 'is-enabled' : ''}`}
            aria-hidden="true"
          />
          <span className={c('setting-item-label')}>{t('Field contains markdown')}</span>
        </div>
      </div>
    </div>
  );

  return (
    <div ref={measureRef} className={c('setting-item-wrapper')}>
      <div ref={elementRef} className={c('setting-item')}>
        {isStatic ? (
          body
        ) : (
          <Droppable
            elementRef={elementRef}
            measureRef={measureRef}
            id={item.id}
            index={itemIndex}
            data={item}
          >
            {body}
          </Droppable>
        )}
        <div className={c('setting-button-wrapper')}>
          <button
            type="button"
            className={c('remove-rule')}
            onClick={deleteKey}
            aria-label={`${t('Remove displayed property')} · ${item.data.metadataKey || itemIndex + 1}`}
          >
            <Icon name="lucide-trash-2" />
          </button>
          <div
            className="mobile-option-setting-drag-icon clickable-icon"
            aria-label={t('Drag to rearrange')}
            ref={bindHandle}
          >
            <Icon name="lucide-grip-horizontal" />
          </div>
        </div>
      </div>
    </div>
  );
}

interface MetadataSettingsProps {
  dataKeys: MetadataSetting[];
  scrollEl: HTMLElement;
  onChange(keys: MetadataSetting[]): void;
  portalContainer: HTMLElement;
}

interface UseKeyModifiersParams {
  onChange(keys: MetadataSetting[]): void;
  inputValue: string;
  keys: MetadataSetting[];
  setKeys: Dispatch<StateUpdater<MetadataSetting[]>>;
  win: Window;
}

function useKeyModifiers({ onChange, inputValue, keys, setKeys }: UseKeyModifiersParams) {
  const updateKeys = (keys: MetadataSetting[]) => {
    onChange(keys);
    setKeys(keys);
  };

  return {
    updateKey: (i: number) => (value: string) => {
      updateKeys(
        update(keys, {
          [i]: {
            data: {
              metadataKey: {
                $set: value,
              },
            },
          },
        })
      );
    },

    updateLabel: (i: number) => (value: string) => {
      updateKeys(
        update(keys, {
          [i]: {
            data: {
              label: {
                $set: value,
              },
            },
          },
        })
      );
    },

    toggleShouldHideLabel: (i: number) => () => {
      updateKeys(
        update(keys, {
          [i]: {
            data: {
              $toggle: ['shouldHideLabel'],
            },
          },
        })
      );
    },

    toggleContainsMarkdown: (i: number) => () => {
      updateKeys(
        update(keys, {
          [i]: {
            data: {
              $toggle: ['containsMarkdown'],
            },
          },
        })
      );
    },

    deleteKey: (i: number) => () => {
      updateKeys(
        update(keys, {
          $splice: [[i, 1]],
        })
      );
    },

    newKey: () => {
      updateKeys(
        update(keys, {
          $push: [
            {
              ...MetadataSettingTemplate,
              id: generateInstanceId(),
              data: {
                metadataKey: inputValue,
                label: '',
                shouldHideLabel: false,
                containsMarkdown: false,
              },
            },
          ],
        })
      );
    },

    moveKey: (drag: Entity, drop: Entity) => {
      const dragPath = drag.getPath();
      const dropPath = drop.getPath();

      const dragIndex = dragPath[dragPath.length - 1];
      const dropIndex = dropPath[dropPath.length - 1];

      if (dragIndex === dropIndex) {
        return;
      }

      const clone = keys.slice();
      const [removed] = clone.splice(dragIndex, 1);
      clone.splice(dropIndex, 0, removed);

      updateKeys(clone);
    },
  };
}

const accepts = [DataTypes.MetadataSetting];

interface OverlayProps {
  keys: MetadataSetting[];
  portalContainer: HTMLElement;
}

function Overlay({ keys, portalContainer }: OverlayProps) {
  return createPortal(
    <DragOverlay>
      {(entity, styles) => {
        const path = entity.getPath();
        const index = path[0];
        const item = keys[index];

        return (
          <div className={c('drag-container')} style={styles}>
            <Item
              item={item}
              itemIndex={index}
              updateKey={noop}
              updateLabel={noop}
              toggleShouldHideLabel={noop}
              toggleContainsMarkdown={noop}
              deleteKey={noop}
              isStatic={true}
            />
          </div>
        );
      }}
    </DragOverlay>,
    portalContainer
  );
}

function RespondToScroll({ scrollEl }: { scrollEl: HTMLElement }): JSX.Element {
  const dndManager = useContext(DndManagerContext);

  useEffect(() => {
    let debounce = 0;

    const onScroll = () => {
      scrollEl.win.clearTimeout(debounce);
      debounce = scrollEl.win.setTimeout(() => {
        dndManager.hitboxEntities.forEach((entity) => {
          entity.recalcInitial();
        });
      }, 100);
    };

    scrollEl.addEventListener('scroll', onScroll, {
      passive: true,
      capture: false,
    });

    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
    };
  }, [scrollEl, dndManager]);

  return null;
}

function MetadataSettings(props: MetadataSettingsProps) {
  const [keys, setKeys] = useState(props.dataKeys);
  const [inputValue, setInputValue] = useState('');
  const { getShouldIMEBlockAction, ...inputProps } = useIMEInputProps();
  const win = getParentWindow(props.scrollEl);

  const {
    updateKey,
    updateLabel,
    toggleShouldHideLabel,
    toggleContainsMarkdown,
    deleteKey,
    newKey,
    moveKey,
  } = useKeyModifiers({
    onChange: props.onChange,
    inputValue,
    keys,
    setKeys,
    win,
  });

  return (
    <>
      <DndContext win={win} onDrop={moveKey}>
        <RespondToScroll scrollEl={props.scrollEl} />
        <DndScope>
          <Sortable axis="vertical">
            {keys.map((k, i) => {
              return (
                <Item
                  key={k.id}
                  item={k}
                  itemIndex={i}
                  updateKey={updateKey(i)}
                  updateLabel={updateLabel(i)}
                  toggleShouldHideLabel={toggleShouldHideLabel(i)}
                  toggleContainsMarkdown={toggleContainsMarkdown(i)}
                  deleteKey={deleteKey(i)}
                />
              );
            })}
            <SortPlaceholder accepts={accepts} index={keys.length} />
          </Sortable>
        </DndScope>
        <Overlay keys={keys} portalContainer={props.portalContainer} />
      </DndContext>
      <div className={c('setting-key-input-wrapper')}>
        <input
          aria-label={t('Metadata key')}
          placeholder={t('Metadata key')}
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (getShouldIMEBlockAction()) return;

            if (e.key === 'Enter') {
              newKey();
              setInputValue('');
              return;
            }

            if (e.key === 'Escape') {
              setInputValue('');
              (e.target as HTMLInputElement).blur();
            }
          }}
          {...inputProps}
        />
        <button
          type="button"
          aria-label={t('Add key')}
          onClick={() => {
            newKey();
            setInputValue('');
          }}
        >
          {t('Add key')}
        </button>
      </div>
    </>
  );
}

export function renderMetadataSettings(
  containerEl: HTMLElement,
  scrollEl: HTMLElement,
  keys: MetadataSetting[],
  onChange: (key: MetadataSetting[]) => void
) {
  render(
    <MetadataSettings
      dataKeys={keys}
      scrollEl={scrollEl}
      onChange={onChange}
      portalContainer={getParentBodyElement(containerEl)}
    />,
    containerEl
  );
}

export function cleanupMetadataSettings(containerEl: HTMLElement) {
  unmountComponentAtNode(containerEl);
}
