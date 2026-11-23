import update, { Spec } from 'immutability-helper';
import {
  App,
  DropdownComponent,
  Modal,
  PluginSettingTab,
  SearchComponent,
  Setting,
  ToggleComponent,
} from 'obsidian';

import { KanbanView } from './KanbanView';
import {
  c,
  generateInstanceId,
  getDefaultDateFormat,
  getDefaultTimeFormat,
} from './components/helpers';
import { parseArchiveLimit } from './helpers/archiveLimit';
import {
  BoardStructurePreset,
  formatPresetsText,
  normalizeBoardStructurePresets,
  parsePresetsText,
} from './helpers/boardStructurePresets';
import { CardFilterState } from './helpers/cardFilters';
import {
  SettingsScope,
  filterSettingsEntries,
  normalizeSettingsQuery,
  type SettingsSearchEntry,
} from './helpers/settingsSearch';
import {
  DataKey,
  DateColor,
  DateColorSetting,
  DateColorSettingTemplate,
  MetadataSetting,
  MetadataSettingTemplate,
  TagColor,
  TagColorSetting,
  TagColorSettingTemplate,
  TagSort,
  TagSortSetting,
  TagSortSettingTemplate,
} from './components/types';
import { getParentWindow } from './dnd/util/getWindow';
import { t } from './lang/helpers';
import KanbanPlugin from './main';
import { frontmatterKey } from './parsers/common';
import {
  addW2ResetButton,
  addW2ScopeNote,
  addW2SelectOptions,
  createSearchSelect,
  defaultDateTrigger,
  defaultMetadataPosition,
  defaultTimeTrigger,
  getListOptions,
} from './settingHelpers';
import { cleanUpDateSettings, renderDateSettings } from './settings/DateColorSettings';
import { cleanupMetadataSettings, renderMetadataSettings } from './settings/MetadataSettings';
import { cleanUpTagSettings, renderTagSettings } from './settings/TagColorSettings';
import { cleanUpTagSortSettings, renderTagSortSettings } from './settings/TagSortSettings';
import {
  W2Group,
  W2KanbanSettings,
  W2ViewSettings,
  W2_GROUP_LABELS,
  W2_SETTINGS_CATALOG,
  W2_IMPLEMENTED_SETTING_KEYS,
  W2_SUBTASK_FIELDS,
  W2_SUBTASK_LABEL_KEYS,
  W2_UI_KEYS,
  W2SettingDescriptor,
  W2SettingKey,
  formatSectionMapText,
  getDefaultW2KanbanSettings,
  getDefaultW2Paths,
  getW2SettingDescriptor,
  normalizeLaneList,
  normalizeBoardStyle,
  normalizeCardCreationDate,
  normalizeSubtaskDisplay,
  normalizeVaultPath,
  formatKanbanCardTemplatesText,
  parseKanbanCardTemplates,
  parseSectionMapText,
  reportW2SettingProblem,
} from './settings/w2Settings';

const numberRegEx = /^\d+(?:\.\d+)?$/;
const PRIMARY_W2_SETTINGS: W2SettingKey[] = ['board-style', 'board-workflow-ui', 'card-creation-date'];

function normalizeW2ControlValue(key: W2SettingKey, value: unknown): unknown {
  if (key === 'board-style') return normalizeBoardStyle(value);
  if (key === 'card-creation-date') return normalizeCardCreationDate(value);
  if (key === 'board-workflow-ui') return value === true;
  return value;
}

/** Волна 2: ключи, значения которых — пути от корня vault. */
const W2_PATH_KEYS: W2SettingKey[] = [
  'kanban-data-folder',
  'kanban-journal-path',
  'kanban-reports-folder',
  'kanban-snapshots-folder',
  'kanban-presets-path',
];

export type KanbanFormat = 'basic' | 'board' | 'table' | 'list';

export interface KanbanSettings extends W2KanbanSettings {
  [frontmatterKey]?: KanbanFormat;
  'append-archive-date'?: boolean;
  'archive-date-format'?: string;
  'archive-date-separator'?: string;
  'archive-with-date'?: boolean;
  'board-structure-default-preset'?: string;
  'board-structure-folder'?: string;
  'board-structure-presets'?: BoardStructurePreset[];
  'board-structure-template'?: string;
  'date-colors'?: DateColor[];
  'date-display-format'?: string;
  'date-format'?: string;
  'date-picker-week-start'?: number;
  'date-time-display-format'?: string;
  'date-trigger'?: string;
  'full-list-lane-width'?: boolean;
  'hide-card-count'?: boolean;
  'inline-metadata-position'?: 'body' | 'footer' | 'metadata-table';
  'lane-width'?: number;
  'link-date-to-daily-note'?: boolean;
  'list-collapse'?: boolean[];
  'max-archive-size'?: number;
  'metadata-keys'?: DataKey[];
  'move-dates'?: boolean;
  'move-tags'?: boolean;
  'move-task-metadata'?: boolean;
  'new-card-insertion-method'?: 'prepend' | 'prepend-compact' | 'append';
  'new-line-trigger'?: 'enter' | 'shift-enter';
  'new-note-folder'?: string;
  'new-note-template'?: string;
  'show-add-list'?: boolean;
  'show-archive-all'?: boolean;
  'show-board-settings'?: boolean;
  'show-checkboxes'?: boolean;
  'show-relative-date'?: boolean;
  'show-search'?: boolean;
  'show-set-view'?: boolean;
  'show-view-as-markdown'?: boolean;
  'table-sizing'?: Record<string, number>;
  'tag-action'?: 'kanban' | 'obsidian';
  'tag-colors'?: TagColor[];
  'tag-sort'?: TagSort[];
  'time-format'?: string;
  'time-trigger'?: string;
  'debug-logging'?: boolean;
}

export interface KanbanViewSettings extends W2ViewSettings {
  [frontmatterKey]?: KanbanFormat;
  'list-collapse'?: boolean[];
  /** B6.4: сохранённый пресет фильтра карточек (влияет только на отображение). */
  'card-filter'?: CardFilterState;
}

export const settingKeyLookup: Set<keyof KanbanSettings> = new Set([
  frontmatterKey,
  'append-archive-date',
  'archive-date-format',
  'archive-date-separator',
  'archive-with-date',
  'board-structure-default-preset',
  'board-structure-folder',
  'board-structure-presets',
  'board-structure-template',
  'date-colors',
  'date-display-format',
  'date-format',
  'date-picker-week-start',
  'date-time-display-format',
  'date-trigger',
  'full-list-lane-width',
  'hide-card-count',
  'inline-metadata-position',
  'lane-width',
  'link-date-to-daily-note',
  'list-collapse',
  'max-archive-size',
  'metadata-keys',
  'move-dates',
  'move-tags',
  'move-task-metadata',
  'new-card-insertion-method',
  'new-line-trigger',
  'new-note-folder',
  'new-note-template',
  'show-add-list',
  'show-archive-all',
  'show-board-settings',
  'show-checkboxes',
  'show-relative-date',
  'show-search',
  'show-set-view',
  'show-view-as-markdown',
  'table-sizing',
  'tag-action',
  'tag-colors',
  'tag-sort',
  'time-format',
  'time-trigger',
  'debug-logging',
  // Волна 2 (W2-CONTRACT §1): все ключи глобальные и переопределяемые на доске (D36).
  'kanban-data-folder',
  'kanban-journal-enabled',
  'kanban-journal-path',
  'kanban-reports-folder',
  'kanban-snapshots-folder',
  'kanban-presets-path',
  'kanban-presets-by-section',
  'kanban-presets-section-map',
  'kanban-card-templates',
  'kanban-saved-views',
  'board-style',
  'board-workflow-ui',
  'targeted-settings-write',
  'card-creation-date',
  'card-creation-date-format',
  'archive-done-after-days',
  'archive-done-auto',
  'lane-overdue-counter',
  'lane-overdue-threshold-days',
  'focus-mode',
  'focus-mode-manual-list',
  'swimlane-group-by',
  'card-color-by-priority',
  'subtask-display',
]);

export type SettingRetriever = <K extends keyof KanbanSettings>(
  key: K,
  supplied?: KanbanSettings
) => KanbanSettings[K];

export interface SettingRetrievers {
  getGlobalSettings: () => KanbanSettings;
  getGlobalSetting: SettingRetriever;
  getSetting: SettingRetriever;
}

export interface SettingsManagerConfig {
  onSettingsChange: (newSettings: KanbanSettings) => void | boolean | Promise<boolean | void>;
}

export class SettingsManager {
  win: Window;
  app: App;
  plugin: KanbanPlugin;
  config: SettingsManagerConfig;
  settings: KanbanSettings;
  cleanupFns: Array<() => void> = [];
  applyDebounceTimer: number = 0;
  private acceptedSettings: KanbanSettings;
  private settingsRevision = 0;
  private w2SaveStatus: HTMLElement | null = null;
  private settingSourceUpdates: Array<() => void> = [];
  private readonly settingsWindow = window;

  constructor(plugin: KanbanPlugin, config: SettingsManagerConfig, settings: KanbanSettings) {
    this.app = plugin.app;
    this.plugin = plugin;
    this.config = config;
    this.settings = settings;
    this.acceptedSettings = settings;
  }

  applySettingsUpdate(spec: Spec<KanbanSettings>) {
    this.settingsWindow.clearTimeout(this.applyDebounceTimer);
    this.settings = update(this.settings, spec);
    const next = this.settings;
    const revision = ++this.settingsRevision;
    this.settingSourceUpdates.forEach((refresh) => refresh());

    // Save from the plugin window so closing a settings popout does not cancel the write.
    this.applyDebounceTimer = this.settingsWindow.setTimeout(async () => {
      const accepted = await this.config.onSettingsChange(next);
      if (accepted === false) {
        if (this.settingsRevision === revision) {
          this.settings = this.acceptedSettings;
          this.settingSourceUpdates.forEach((refresh) => refresh());
        }
        this.w2SaveStatus?.setText(t('Settings were not saved. Reopen this panel to reload saved values.'));
      } else {
        this.acceptedSettings = next;
        this.w2SaveStatus?.setText('');
      }
    }, 1000);
  }

  getSetting(key: keyof KanbanSettings, local: boolean) {
    if (local) {
      return [this.settings[key], this.plugin.settings[key]];
    }

    return [this.settings[key], null];
  }

  constructUI(contentEl: HTMLElement, heading: string, local: boolean) {
    this.win = contentEl.win;
    this.settingSourceUpdates = [];

    contentEl.addClass(c('settings-panel'));
    contentEl.dataset.kanbanSettingsScope = local ? 'board' : 'global';
    contentEl.createEl('h3', { text: heading, cls: c('settings-heading') });
    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text: local
        ? t('These settings will take precedence over the default Kanban board settings.')
        : t('Set the default Kanban board settings. Settings can be overridden on a board-by-board basis.'),
    });
    const search = contentEl.createDiv({ cls: c('settings-search') });
    const primary = contentEl.createDiv({ cls: c('settings-primary') });
    primary.createEl('h4', { text: t('Appearance and cards') });
    for (const key of PRIMARY_W2_SETTINGS) {
      const descriptor = getW2SettingDescriptor(key);
      if (descriptor) this.buildW2SettingRow(primary, descriptor, local, true);
    }
    this.constructCheckboxSetting(primary, local);
    this.w2SaveStatus = contentEl.createEl('p', {
      cls: `setting-item-description ${c('settings-save-status')}`,
      attr: { role: 'status' },
    });

    const more = contentEl.createEl('details', { cls: c('settings-more') });
    more.createEl('summary', { text: t('Other settings') });
    const moreContent = more.createDiv({ cls: c('settings-more-content') });
    let rendered = false;
    const renderMore = () => {
      if (rendered) return;
      rendered = true;
      this.constructAdvancedSettings(moreContent, local);
      if (!local) this.constructBoardStructurePresetSettings(moreContent);
    };
    more.addEventListener('toggle', () => {
      if (more.open) renderMore();
    });
    this.attachSettingsSearch(search, primary, more, renderMore, local);
  }

  private constructCheckboxSetting(contentEl: HTMLElement, local: boolean) {
    const key = 'show-checkboxes';
    const setting = new Setting(contentEl)
      .setName(t('Display card checkbox'))
      .setDesc(t('When toggled, a checkbox will be displayed with each card'));
    setting.settingEl.dataset.kanbanSetting = key;
    let toggleComponent!: ToggleComponent;
    setting.addToggle((toggle) => {
      toggleComponent = toggle;
      const [value, globalValue] = this.getSetting(key, local);
      toggle.setValue(Boolean(value === undefined ? globalValue : value));
      toggle.onChange((next) => this.applySettingsUpdate({ [key]: { $set: next } }));
    });
    if (local) {
      this.addPrimaryInheritance(setting, key, () => {
        const [, globalValue] = this.getSetting(key, true);
        toggleComponent.setValue(Boolean(globalValue));
      });
    } else {
      addW2ResetButton({
        setting,
        manager: this,
        key,
        onReset: () => toggleComponent.setValue(false),
      });
    }
  }

  private addPrimaryInheritance(setting: Setting, key: keyof KanbanSettings, onReset?: () => void) {
    const source = addW2ScopeNote(setting, '');
    let control!: HTMLButtonElement;
    setting.addButton((button) => {
      control = button.buttonEl;
      control.addClass(c('settings-inherit'));
      button.setButtonText(t('Use all-board setting')).onClick(() => {
        onReset?.();
        // Some native controls invoke onChange when their displayed value is updated.
        this.applySettingsUpdate({ $unset: [key] });
      });
    });
    const refresh = () => {
      const inherited = this.settings[key] === undefined;
      source.setText(t(inherited ? 'Inherits from all boards' : 'Set for this board'));
      control.hidden = inherited;
    };
    this.settingSourceUpdates.push(refresh);
    refresh();
  }

  private constructAdvancedSettings(contentEl: HTMLElement, local: boolean) {
    const { templateFiles, vaultFolders, templateWarning } = getListOptions(this.app);

    new Setting(contentEl)
      .setName(t('New line trigger'))
      .setDesc(
        t(
          'Select whether Enter or Shift+Enter creates a new line. The opposite of what you choose will create and complete editing of cards and lists.'
        )
      )
      .addDropdown((dropdown) => {
        dropdown.addOption('shift-enter', t('Shift + Enter'));
        dropdown.addOption('enter', t('Enter'));

        const [value, globalValue] = this.getSetting('new-line-trigger', local);

        dropdown.setValue((value as string) || (globalValue as string) || 'shift-enter');
        dropdown.onChange((value) => {
          this.applySettingsUpdate({
            'new-line-trigger': {
              $set: value as 'enter' | 'shift-enter',
            },
          });
        });
      });

    new Setting(contentEl)
      .setName(t('Prepend / append new cards'))
      .setDesc(
        t('This setting controls whether new cards are added to the beginning or end of the list.')
      )
      .addDropdown((dropdown) => {
        dropdown.addOption('prepend', t('Prepend'));
        dropdown.addOption('prepend-compact', t('Prepend (compact)'));
        dropdown.addOption('append', t('Append'));

        const [value, globalValue] = this.getSetting('new-card-insertion-method', local);

        dropdown.setValue((value as string) || (globalValue as string) || 'append');
        dropdown.onChange((value) => {
          this.applySettingsUpdate({
            'new-card-insertion-method': {
              $set: value as 'prepend' | 'append',
            },
          });
        });
      });

    new Setting(contentEl)
      .setName(t('Hide card counts in list titles'))
      .setDesc(t('When toggled, card counts are hidden from the list title'))
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('hide-card-count', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'hide-card-count': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('hide-card-count', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['hide-card-count'],
                });
              });
          });
      });

    new Setting(contentEl)
      .setName(t('List width'))
      .setDesc(t('Enter a number to set the list width in pixels.'))
      .addText((text) => {
        const [value, globalValue] = this.getSetting('lane-width', local);

        text.inputEl.setAttr('type', 'number');
        text.inputEl.placeholder = `${globalValue ? globalValue : '272'} (default)`;
        text.inputEl.value = value ? value.toString() : '';

        text.onChange((val) => {
          if (val && numberRegEx.test(val)) {
            text.inputEl.removeClass('error');

            this.applySettingsUpdate({
              'lane-width': {
                $set: parseInt(val),
              },
            });

            return;
          }

          if (val) {
            text.inputEl.addClass('error');
          }

          this.applySettingsUpdate({
            $unset: ['lane-width'],
          });
        });
      });

    new Setting(contentEl).setName(t('Expand lists to full width in list view')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('full-list-lane-width', local);

          if (value !== undefined) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined) {
            toggle.setValue(globalValue as boolean);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'full-list-lane-width': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('full-list-lane-width', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['full-list-lane-width'],
              });
            });
        });
    });

    new Setting(contentEl)
      .setName(t('Maximum number of archived cards'))
      .setDesc(
        t(
          "Archived cards can be viewed in markdown mode. This setting will begin removing old cards once the limit is reached. Setting this value to -1 will allow a board's archive to grow infinitely."
        )
      )
      .addText((text) => {
        const [value, globalValue] = this.getSetting('max-archive-size', local);

        text.inputEl.setAttr('type', 'number');
        // K08: nullish-проверка, чтобы явный 0 отображался, а не выглядел пустым.
        text.inputEl.placeholder = `${globalValue !== undefined && globalValue !== null ? globalValue : -1} (default)`;
        text.inputEl.value = value !== undefined && value !== null ? value.toString() : '';

        text.onChange((val) => {
          const trimmed = (val || '').trim();

          if (!trimmed) {
            text.inputEl.removeClass('error');
            this.applySettingsUpdate({ $unset: ['max-archive-size'] });
            return;
          }

          // K08: свой integer-парсер архива; дроби и отрицательные (кроме -1)
          // отклоняются, чтобы опечатка не удаляла карточки.
          const parsed = parseArchiveLimit(trimmed);

          if (parsed !== undefined) {
            text.inputEl.removeClass('error');
            this.applySettingsUpdate({
              'max-archive-size': {
                $set: parsed,
              },
            });

            return;
          }

          text.inputEl.addClass('error');
          this.applySettingsUpdate({ $unset: ['max-archive-size'] });
        });
      });

    new Setting(contentEl)
      .setName(t('Note template'))
      .setDesc(t('This template will be used when creating new notes from Kanban cards.'))
      .then(
        createSearchSelect({
          choices: templateFiles,
          key: 'new-note-template',
          warningText: templateWarning,
          local,
          placeHolderStr: t('No template'),
          manager: this,
        })
      );

    new Setting(contentEl)
      .setName(t('Note folder'))
      .setDesc(
        t(
          'Notes created from Kanban cards will be placed in this folder. If blank, they will be placed in the default location for this vault.'
        )
      )
      .then(
        createSearchSelect({
          choices: vaultFolders,
          key: 'new-note-folder',
          local,
          placeHolderStr: t('Default folder'),
          manager: this,
        })
      );

    contentEl.createEl('h4', { text: t('Tags') });

    new Setting(contentEl)
      .setName(t('Move tags to card footer'))
      .setDesc(
        t("When toggled, tags will be displayed in the card's footer instead of the card's body.")
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('move-tags', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'move-tags': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('move-tags', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['move-tags'],
                });
              });
          });
      });

    new Setting(contentEl)
      .setName(t('Tag click action'))
      .setDesc(
        t(
          'This setting controls whether clicking the tags displayed below the card title opens the Obsidian search or the Kanban board search.'
        )
      )
      .addDropdown((dropdown) => {
        dropdown.addOption('kanban', t('Search Kanban Board'));
        dropdown.addOption('obsidian', t('Search Obsidian Vault'));

        const [value, globalValue] = this.getSetting('tag-action', local);

        dropdown.setValue((value as string) || (globalValue as string) || 'obsidian');
        dropdown.onChange((value) => {
          this.applySettingsUpdate({
            'tag-action': {
              $set: value as 'kanban' | 'obsidian',
            },
          });
        });
      });

    new Setting(contentEl).then((setting) => {
      const [value, globalValue] = this.getSetting('tag-sort', local);

      const keys: TagSortSetting[] = ((value || globalValue || []) as TagSort[]).map((k) => {
        return {
          ...TagSortSettingTemplate,
          id: generateInstanceId(),
          data: k,
        };
      });

      renderTagSortSettings(setting.settingEl, contentEl, keys, (keys: TagSortSetting[]) =>
        this.applySettingsUpdate({
          'tag-sort': {
            $set: keys.map((k) => k.data),
          },
        })
      );

      this.cleanupFns.push(() => {
        if (setting.settingEl) {
          cleanUpTagSortSettings(setting.settingEl);
        }
      });
    });

    new Setting(contentEl).then((setting) => {
      const [value] = this.getSetting('tag-colors', local);

      const keys: TagColorSetting[] = ((value || []) as TagColor[]).map((k) => {
        return {
          ...TagColorSettingTemplate,
          id: generateInstanceId(),
          data: k,
        };
      });

      renderTagSettings(setting.settingEl, keys, (keys: TagColorSetting[]) =>
        this.applySettingsUpdate({
          'tag-colors': {
            $set: keys.map((k) => k.data),
          },
        })
      );

      this.cleanupFns.push(() => {
        if (setting.settingEl) {
          cleanUpTagSettings(setting.settingEl);
        }
      });
    });

    contentEl.createEl('h4', { text: t('Date & Time') });

    new Setting(contentEl)
      .setName(t('Move dates to card footer'))
      .setDesc(
        t("When toggled, dates will be displayed in the card's footer instead of the card's body.")
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('move-dates', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'move-dates': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('move-dates', local);
                toggleComponent.setValue((globalValue as boolean) ?? true);

                this.applySettingsUpdate({
                  $unset: ['move-dates'],
                });
              });
          });
      });

    new Setting(contentEl)
      .setName(t('Date trigger'))
      .setDesc(t('When this is typed, it will trigger the date selector'))
      .addText((text) => {
        const [value, globalValue] = this.getSetting('date-trigger', local);

        if (value || globalValue) {
          text.setValue((value || globalValue) as string);
        }

        text.setPlaceholder((globalValue as string) || defaultDateTrigger);

        text.onChange((newValue) => {
          if (newValue) {
            this.applySettingsUpdate({
              'date-trigger': {
                $set: newValue,
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['date-trigger'],
            });
          }
        });
      });

    new Setting(contentEl)
      .setName(t('Time trigger'))
      .setDesc(t('When this is typed, it will trigger the time selector'))
      .addText((text) => {
        const [value, globalValue] = this.getSetting('time-trigger', local);

        if (value || globalValue) {
          text.setValue((value || globalValue) as string);
        }

        text.setPlaceholder((globalValue as string) || defaultTimeTrigger);

        text.onChange((newValue) => {
          if (newValue) {
            this.applySettingsUpdate({
              'time-trigger': {
                $set: newValue,
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['time-trigger'],
            });
          }
        });
      });

    new Setting(contentEl).setName(t('Date format')).then((setting) => {
      setting.addMomentFormat((mf) => {
        setting.descEl.appendChild(
          createFragment((frag) => {
            frag.appendText(t('This format will be used when saving dates in markdown.'));
            frag.createEl('br');
            frag.appendText(t('For more syntax, refer to') + ' ');
            frag.createEl(
              'a',
              {
                text: t('format reference'),
                href: 'https://momentjs.com/docs/#/displaying/format/',
              },
              (a) => {
                a.setAttr('target', '_blank');
              }
            );
            frag.createEl('br');
            frag.appendText(t('Your current syntax looks like this') + ': ');
            mf.setSampleEl(frag.createEl('b', { cls: 'u-pop' }));
            frag.createEl('br');
          })
        );

        const [value, globalValue] = this.getSetting('date-format', local);
        const defaultFormat = getDefaultDateFormat(this.app);

        mf.setPlaceholder(defaultFormat);
        mf.setDefaultFormat(defaultFormat);

        if (value || globalValue) {
          mf.setValue((value || globalValue) as string);
        }

        mf.onChange((newValue) => {
          if (newValue) {
            this.applySettingsUpdate({
              'date-format': {
                $set: newValue,
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['date-format'],
            });
          }
        });
      });
    });

    new Setting(contentEl).setName(t('Time format')).then((setting) => {
      setting.addMomentFormat((mf) => {
        setting.descEl.appendChild(
          createFragment((frag) => {
            frag.appendText(t('For more syntax, refer to') + ' ');
            frag.createEl(
              'a',
              {
                text: t('format reference'),
                href: 'https://momentjs.com/docs/#/displaying/format/',
              },
              (a) => {
                a.setAttr('target', '_blank');
              }
            );
            frag.createEl('br');
            frag.appendText(t('Your current syntax looks like this') + ': ');
            mf.setSampleEl(frag.createEl('b', { cls: 'u-pop' }));
            frag.createEl('br');
          })
        );

        const [value, globalValue] = this.getSetting('time-format', local);
        const defaultFormat = getDefaultTimeFormat(this.app);

        mf.setPlaceholder(defaultFormat);
        mf.setDefaultFormat(defaultFormat);

        if (value || globalValue) {
          mf.setValue((value || globalValue) as string);
        }

        mf.onChange((newValue) => {
          if (newValue) {
            this.applySettingsUpdate({
              'time-format': {
                $set: newValue,
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['time-format'],
            });
          }
        });
      });
    });

    new Setting(contentEl).setName(t('Date display format')).then((setting) => {
      setting.addMomentFormat((mf) => {
        setting.descEl.appendChild(
          createFragment((frag) => {
            frag.appendText(t('This format will be used when displaying dates in Kanban cards.'));
            frag.createEl('br');
            frag.appendText(t('For more syntax, refer to') + ' ');
            frag.createEl(
              'a',
              {
                text: t('format reference'),
                href: 'https://momentjs.com/docs/#/displaying/format/',
              },
              (a) => {
                a.setAttr('target', '_blank');
              }
            );
            frag.createEl('br');
            frag.appendText(t('Your current syntax looks like this') + ': ');
            mf.setSampleEl(frag.createEl('b', { cls: 'u-pop' }));
            frag.createEl('br');
          })
        );

        const [value, globalValue] = this.getSetting('date-display-format', local);
        const defaultFormat = getDefaultDateFormat(this.app);

        mf.setPlaceholder(defaultFormat);
        mf.setDefaultFormat(defaultFormat);

        if (value || globalValue) {
          mf.setValue((value || globalValue) as string);
        }

        mf.onChange((newValue) => {
          if (newValue) {
            this.applySettingsUpdate({
              'date-display-format': {
                $set: newValue,
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['date-display-format'],
            });
          }
        });
      });
    });

    new Setting(contentEl)
      .setName(t('Show relative date'))
      .setDesc(
        t(
          "When toggled, cards will display the distance between today and the card's date. eg. 'In 3 days', 'A month ago'. Relative dates will not be shown for dates from the Tasks and Dataview plugins."
        )
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('show-relative-date', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'show-relative-date': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('show-relative-date', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['show-relative-date'],
                });
              });
          });
      });

    new Setting(contentEl)
      .setName(t('Link dates to daily notes'))
      .setDesc(t('When toggled, dates will link to daily notes. Eg. [[2021-04-26]]'))
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('link-date-to-daily-note', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'link-date-to-daily-note': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('link-date-to-daily-note', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['link-date-to-daily-note'],
                });
              });
          });
      });

    new Setting(contentEl).then((setting) => {
      const [value] = this.getSetting('date-colors', local);

      const keys: DateColorSetting[] = ((value || []) as DateColor[]).map((k) => {
        return {
          ...DateColorSettingTemplate,
          id: generateInstanceId(),
          data: k,
        };
      });

      renderDateSettings(
        setting.settingEl,
        keys,
        (keys: DateColorSetting[]) =>
          this.applySettingsUpdate({
            'date-colors': {
              $set: keys.map((k) => k.data),
            },
          }),
        () => {
          const [value, globalValue] = this.getSetting('date-display-format', local);
          const defaultFormat = getDefaultDateFormat(this.app);
          return value || globalValue || defaultFormat;
        },
        () => {
          const [value, globalValue] = this.getSetting('time-format', local);
          const defaultFormat = getDefaultTimeFormat(this.app);
          return value || globalValue || defaultFormat;
        }
      );

      this.cleanupFns.push(() => {
        if (setting.settingEl) {
          cleanUpDateSettings(setting.settingEl);
        }
      });
    });

    new Setting(contentEl)
      .setName(t('Add date and time to archived cards'))
      .setDesc(
        t(
          'When toggled, the current date and time will be added to the card title when it is archived. Eg. - [ ] 2021-05-14 10:00am My card title'
        )
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('archive-with-date', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'archive-with-date': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('archive-with-date', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['archive-with-date'],
                });
              });
          });
      });

    new Setting(contentEl)
      .setName(t('Add archive date/time after card title'))
      .setDesc(
        t(
          'When toggled, the archived date/time will be added after the card title, e.g.- [ ] My card title 2021-05-14 10:00am. By default, it is inserted before the title.'
        )
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('append-archive-date', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'append-archive-date': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('append-archive-date', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['append-archive-date'],
                });
              });
          });
      });

    new Setting(contentEl)
      .setName(t('Archive date/time separator'))
      .setDesc(t('This will be used to separate the archived date/time from the title'))
      .addText((text) => {
        const [value, globalValue] = this.getSetting('archive-date-separator', local);

        text.inputEl.placeholder = globalValue ? `${globalValue} (default)` : '';
        text.inputEl.value = value ? (value as string) : '';

        text.onChange((val) => {
          if (val) {
            this.applySettingsUpdate({
              'archive-date-separator': {
                $set: val,
              },
            });

            return;
          }

          this.applySettingsUpdate({
            $unset: ['archive-date-separator'],
          });
        });
      });

    new Setting(contentEl).setName(t('Archive date/time format')).then((setting) => {
      setting.addMomentFormat((mf) => {
        setting.descEl.appendChild(
          createFragment((frag) => {
            frag.appendText(t('For more syntax, refer to') + ' ');
            frag.createEl(
              'a',
              {
                text: t('format reference'),
                href: 'https://momentjs.com/docs/#/displaying/format/',
              },
              (a) => {
                a.setAttr('target', '_blank');
              }
            );
            frag.createEl('br');
            frag.appendText(t('Your current syntax looks like this') + ': ');
            mf.setSampleEl(frag.createEl('b', { cls: 'u-pop' }));
            frag.createEl('br');
          })
        );

        const [value, globalValue] = this.getSetting('archive-date-format', local);

        const [dateFmt, globalDateFmt] = this.getSetting('date-format', local);
        const defaultDateFmt = dateFmt || globalDateFmt || getDefaultDateFormat(this.app);
        const [timeFmt, globalTimeFmt] = this.getSetting('time-format', local);
        const defaultTimeFmt = timeFmt || globalTimeFmt || getDefaultTimeFormat(this.app);

        const defaultFormat = `${defaultDateFmt} ${defaultTimeFmt}`;

        mf.setPlaceholder(defaultFormat);
        mf.setDefaultFormat(defaultFormat);

        if (value || globalValue) {
          mf.setValue((value || globalValue) as string);
        }

        mf.onChange((newValue) => {
          if (newValue) {
            this.applySettingsUpdate({
              'archive-date-format': {
                $set: newValue,
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['archive-date-format'],
            });
          }
        });
      });
    });

    new Setting(contentEl)
      .setName(t('Calendar: first day of week'))
      .setDesc(t('Override which day is used as the start of the week'))
      .addDropdown((dropdown) => {
        dropdown.addOption('', t('default'));
        dropdown.addOption('0', t('Sunday'));
        dropdown.addOption('1', t('Monday'));
        dropdown.addOption('2', t('Tuesday'));
        dropdown.addOption('3', t('Wednesday'));
        dropdown.addOption('4', t('Thursday'));
        dropdown.addOption('5', t('Friday'));
        dropdown.addOption('6', t('Saturday'));

        const [value, globalValue] = this.getSetting('date-picker-week-start', local);

        dropdown.setValue(value?.toString() || globalValue?.toString() || '');
        dropdown.onChange((value) => {
          if (value) {
            this.applySettingsUpdate({
              'date-picker-week-start': {
                $set: Number(value),
              },
            });
          } else {
            this.applySettingsUpdate({
              $unset: ['date-picker-week-start'],
            });
          }
        });
      });

    contentEl.createEl('br');
    contentEl.createEl('h4', { text: t('Inline Metadata') });

    new Setting(contentEl)
      .setName(t('Inline metadata position'))
      .setDesc(
        t('Controls where the inline metadata (from the Dataview plugin) will be displayed.')
      )
      .then((s) => {
        let input: DropdownComponent;

        s.addDropdown((dropdown) => {
          input = dropdown;

          dropdown.addOption('body', t('Card body'));
          dropdown.addOption('footer', t('Card footer'));
          dropdown.addOption('metadata-table', t('Merge with linked page metadata'));

          const [value, globalValue] = this.getSetting('inline-metadata-position', local);

          dropdown.setValue(
            value?.toString() || globalValue?.toString() || defaultMetadataPosition
          );
          dropdown.onChange((value: 'body' | 'footer' | 'metadata-table') => {
            if (value) {
              this.applySettingsUpdate({
                'inline-metadata-position': {
                  $set: value,
                },
              });
            } else {
              this.applySettingsUpdate({
                $unset: ['inline-metadata-position'],
              });
            }
          });
        }).addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('inline-metadata-position', local);
              input.setValue((globalValue as string) || defaultMetadataPosition);

              this.applySettingsUpdate({
                $unset: ['inline-metadata-position'],
              });
            });
        });
      });

    new Setting(contentEl)
      .setName(t('Move task data to card footer'))
      .setDesc(
        t(
          "When toggled, task data (from the Tasks plugin) will be displayed in the card's footer instead of the card's body."
        )
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('move-task-metadata', local);

            if (value !== undefined) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined) {
              toggle.setValue(globalValue as boolean);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'move-task-metadata': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('move-task-metadata', local);
                toggleComponent.setValue((globalValue as boolean) ?? true);

                this.applySettingsUpdate({
                  $unset: ['move-task-metadata'],
                });
              });
          });
      });

    contentEl.createEl('br');
    contentEl.createEl('h4', { text: t('Linked Page Metadata') });
    contentEl.createEl('p', {
      cls: c('metadata-setting-desc'),
      text: t(
        'Display metadata for the first note linked within a card. Specify which metadata keys to display below. An optional label can be provided, and labels can be hidden altogether.'
      ),
    });

    new Setting(contentEl).then((setting) => {
      setting.settingEl.addClass(c('draggable-setting-container'));

      const [value] = this.getSetting('metadata-keys', local);

      const keys: MetadataSetting[] = ((value as DataKey[]) || ([] as DataKey[])).map((k) => {
        return {
          ...MetadataSettingTemplate,
          id: generateInstanceId(),
          data: k,
          win: getParentWindow(contentEl),
        };
      });

      renderMetadataSettings(setting.settingEl, contentEl, keys, (keys: MetadataSetting[]) =>
        this.applySettingsUpdate({
          'metadata-keys': {
            $set: keys.map((k) => k.data),
          },
        })
      );

      this.cleanupFns.push(() => {
        if (setting.settingEl) {
          cleanupMetadataSettings(setting.settingEl);
        }
      });
    });

    contentEl.createEl('h4', { text: t('Board Header Buttons') });

    new Setting(contentEl).setName(t('Add a list')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('show-add-list', local);

          if (value !== undefined && value !== null) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined && globalValue !== null) {
            toggle.setValue(globalValue as boolean);
          } else {
            // default
            toggle.setValue(true);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'show-add-list': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('show-add-list', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['show-add-list'],
              });
            });
        });
    });

    new Setting(contentEl).setName(t('Archive completed cards')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('show-archive-all', local);

          if (value !== undefined && value !== null) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined && globalValue !== null) {
            toggle.setValue(globalValue as boolean);
          } else {
            // default
            toggle.setValue(true);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'show-archive-all': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('show-archive-all', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['show-archive-all'],
              });
            });
        });
    });

    new Setting(contentEl).setName(t('Open as markdown')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('show-view-as-markdown', local);

          if (value !== undefined && value !== null) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined && globalValue !== null) {
            toggle.setValue(globalValue as boolean);
          } else {
            // default
            toggle.setValue(true);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'show-view-as-markdown': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('show-view-as-markdown', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['show-view-as-markdown'],
              });
            });
        });
    });

    new Setting(contentEl).setName(t('Open board settings')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('show-board-settings', local);

          if (value !== undefined && value !== null) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined && globalValue !== null) {
            toggle.setValue(globalValue as boolean);
          } else {
            // default
            toggle.setValue(true);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'show-board-settings': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('show-board-settings', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['show-board-settings'],
              });
            });
        });
    });

    new Setting(contentEl).setName(t('Search...')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('show-search', local);

          if (value !== undefined && value !== null) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined && globalValue !== null) {
            toggle.setValue(globalValue as boolean);
          } else {
            // default
            toggle.setValue(true);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'show-search': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('show-search', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['show-search'],
              });
            });
        });
    });

    new Setting(contentEl).setName(t('Board view')).then((setting) => {
      let toggleComponent: ToggleComponent;

      setting
        .addToggle((toggle) => {
          toggleComponent = toggle;

          const [value, globalValue] = this.getSetting('show-set-view', local);

          if (value !== undefined && value !== null) {
            toggle.setValue(value as boolean);
          } else if (globalValue !== undefined && globalValue !== null) {
            toggle.setValue(globalValue as boolean);
          } else {
            // default
            toggle.setValue(true);
          }

          toggle.onChange((newValue) => {
            this.applySettingsUpdate({
              'show-set-view': {
                $set: newValue,
              },
            });
          });
        })
        .addExtraButton((b) => {
          b.setIcon('lucide-rotate-ccw')
            .setTooltip(t('Reset to default'))
            .onClick(() => {
              const [, globalValue] = this.getSetting('show-set-view', local);
              toggleComponent.setValue(!!globalValue);

              this.applySettingsUpdate({
                $unset: ['show-set-view'],
              });
            });
        });
    });

    contentEl.createEl('br');
    contentEl.createEl('h4', { text: t('Debug') });

    new Setting(contentEl)
      .setName(t('Debug logging'))
      .setDesc(
        t(
          'When toggled, the plugin will print detailed diagnostic logs to the developer console (Ctrl+Shift+I). Useful for troubleshooting the Note folder dropdown and other Choices.js-related issues. Off by default.'
        )
      )
      .then((setting) => {
        let toggleComponent: ToggleComponent;

        setting
          .addToggle((toggle) => {
            toggleComponent = toggle;

            const [value, globalValue] = this.getSetting('debug-logging', local);

            if (value !== undefined && value !== null) {
              toggle.setValue(value as boolean);
            } else if (globalValue !== undefined && globalValue !== null) {
              toggle.setValue(globalValue as boolean);
            } else {
              // default off
              toggle.setValue(false);
            }

            toggle.onChange((newValue) => {
              this.applySettingsUpdate({
                'debug-logging': {
                  $set: newValue,
                },
              });
            });
          })
          .addExtraButton((b) => {
            b.setIcon('lucide-rotate-ccw')
              .setTooltip(t('Reset to default'))
              .onClick(() => {
                const [, globalValue] = this.getSetting('debug-logging', local);
                toggleComponent.setValue(!!globalValue);

                this.applySettingsUpdate({
                  $unset: ['debug-logging'],
                });
              });
          });
      });
    this.constructW2Settings(contentEl, local);
  }

  private attachSettingsSearch(
    wrapper: HTMLElement,
    primary: HTMLElement,
    more: HTMLDetailsElement,
    renderMore: () => void,
    local: boolean
  ) {
    const search = new SearchComponent(wrapper).setPlaceholder(t('Search settings'));
    search.inputEl.addClass(c('settings-search-input'));
    search.inputEl.setAttribute('aria-label', t('Search settings'));
    const notice = wrapper.createEl('p', {
      cls: `setting-item-description ${c('settings-search-notice')}`,
      attr: { role: 'status' },
    });
    let query = '';
    let previousOpen: boolean | null = null;
    const options = { wipOnly: false, completedOnly: false };
    const apply = () => {
      const active = Boolean(normalizeSettingsQuery(query)) || options.wipOnly || options.completedOnly;
      if (active) {
        previousOpen ??= more.open;
        renderMore();
      }
      const rows = [
        ...Array.from(primary.querySelectorAll<HTMLElement>('.setting-item')),
        ...Array.from(more.querySelectorAll<HTMLElement>('.setting-item')),
      ];
      const scope: SettingsScope = local ? 'local' : 'global';
      const entries: SettingsSearchEntry[] = rows.map((row, index) => ({
        key: row.dataset.kanbanSetting || `row-${index}`,
        label: (row.querySelector('.setting-item-name')?.textContent || '').trim(),
        description: (row.querySelector('.setting-item-description')?.textContent || '').trim(),
        scope,
      }));
      const result = filterSettingsEntries(entries, query, options);
      const matched = new Set(result.matched);
      let foundPrimary = false;
      let foundMore = false;
      rows.forEach((row, index) => {
        const found = matched.has(entries[index]);
        row.hidden = !found;
        if (found) {
          if (primary.contains(row)) foundPrimary = true;
          else foundMore = true;
        }
      });
      primary.hidden = active && !foundPrimary;
      more.hidden = active && !foundMore;
      more.toggleClass(c('settings-filtering'), active);
      if (active) {
        more.open = foundMore;
      } else if (previousOpen !== null) {
        more.open = previousOpen;
        previousOpen = null;
      }
      notice.setText(active ? `${t('Shown matches')}: ${matched.size} / ${result.total}` : '');
    };

    search.onChange((value) => {
      query = value;
      apply();
    });

    const filters = wrapper.createEl('details', { cls: c('settings-search-filters') });
    filters.createEl('summary', { text: t('Search filters') });
    new Setting(filters).setName(t('Only WIP settings')).addToggle((toggle) => {
      toggle.onChange((value) => {
        options.wipOnly = value;
        apply();
      });
    });

    new Setting(filters).setName(t('Only completed settings')).addToggle((toggle) => {
      toggle.onChange((value) => {
        options.completedOnly = value;
        apply();
      });
    });
  }

  /**
   * Волна 2: панель новых настроек (W2-CONTRACT §1, D36).
   *
   * Одна и та же функция рисует строки и в глобальных настройках плагина
   * (`KanbanSettingsTab`), и в панели доски (`SettingsModal`) — поэтому каждый
   * ключ автоматически доступен в двух местах. Локальное значение снимается
   * кнопкой «вернуть как глобально» (`$unset` в `addW2ResetButton`).
   */
  constructW2Settings(contentEl: HTMLElement, local: boolean) {
    contentEl.createEl('h3', { text: t(W2_UI_KEYS.sectionTitle) });

    const groups: W2Group[] = ['storage', 'presets', 'dates', 'display'];

    groups.forEach((group) => {
      const rows = W2_SETTINGS_CATALOG.filter(
        (descriptor) =>
          descriptor.group === group &&
          W2_IMPLEMENTED_SETTING_KEYS.includes(descriptor.key) &&
          !PRIMARY_W2_SETTINGS.includes(descriptor.key)
      );

      if (!rows.length) return;

      contentEl.createEl('h4', { text: t(W2_GROUP_LABELS[group].key) });
      rows.forEach((descriptor) => {
        this.buildW2SettingRow(contentEl, descriptor, local);
      });
    });
  }

  private buildW2SettingRow(
    contentEl: HTMLElement,
    descriptor: W2SettingDescriptor,
    local: boolean,
    primary = false
  ) {
    const key = descriptor.key;
    const { value, fallback, effective } = this.getW2SettingValue(key, local);

    const setting = new Setting(contentEl)
      .setName(t(descriptor.labelKey))
      .setDesc(t(descriptor.descKey));

    setting.settingEl.dataset.kanbanSetting = key;
    if (!primary) addW2ScopeNote(setting, this.getW2ScopeNote(key, local, value, effective));

    const resetToGlobal = (after?: () => void) => {
      if (primary) {
        this.addPrimaryInheritance(setting, key, after);
        return;
      }
      addW2ResetButton({
        setting,
        manager: this,
        key: key as keyof KanbanSettings,
        onReset: after,
      });
    };

    switch (descriptor.rowKind) {
      case 'toggle': {
        let toggle: ToggleComponent;

        setting.addToggle((component) => {
          toggle = component;
          component.setValue(Boolean(effective));
          component.onChange((next) => {
            this.applySettingsUpdate({ [key]: { $set: next } } as any);
          });
        });

        if (local) {
          resetToGlobal(() => {
            const inherited = this.plugin.settings[key] ?? fallback;
            toggle.setValue(key === 'board-workflow-ui' ? inherited === true : Boolean(inherited));
          });
        }

        break;
      }

      case 'select': {
        let dropdown: DropdownComponent;
        setting.addDropdown((component) => {
          dropdown = component;
          addW2SelectOptions(component, descriptor.options || []);
          component.setValue(String(effective ?? ''));

          component.onChange((next) => {
            this.applySettingsUpdate({ [key]: { $set: next } } as any);
          });
        });

        if (local) {
          resetToGlobal(() => {
            const inherited = normalizeW2ControlValue(key, this.plugin.settings[key] ?? fallback);
            dropdown.setValue(String(inherited ?? ''));
          });
        }

        break;
      }

      case 'number': {
        setting.addText((text) => {
          text.inputEl.type = 'number';
          text.inputEl.min = String(descriptor.min ?? 0);
          text.setValue(effective === undefined || effective === null ? '' : String(effective));

          text.onChange((raw) => {
            const trimmed = raw.trim();

            if (!trimmed) {
              this.applySettingsUpdate({ $unset: [key] } as any);
              return;
            }

            if (!numberRegEx.test(trimmed)) {
              reportW2SettingProblem(key, 'invalid-number');
              return;
            }

            this.applySettingsUpdate({ [key]: { $set: Number(trimmed) } } as any);
          });
        });

        if (local) resetToGlobal();

        break;
      }

      case 'text': {
        if (key === 'kanban-presets-section-map') {
          setting.addTextArea((text) => {
            text.inputEl.rows = 3;
            text.setValue(formatSectionMapText(effective));
            text.setPlaceholder(t(W2_UI_KEYS.sectionMapPlaceholder));

            text.onChange((raw) => {
              const map = parseSectionMapText(raw);

              if (Object.keys(map).length) {
                this.applySettingsUpdate({ [key]: { $set: map } } as any);
              } else {
                this.applySettingsUpdate({ $unset: [key] } as any);
              }
            });
          });
        } else {
          setting.addText((text) => {
            if (W2_PATH_KEYS.includes(key as W2SettingKey)) {
              const dataFolder = this.getW2SettingValue('kanban-data-folder', local).effective;
              const defaults = getDefaultW2Paths(dataFolder);

              text.setPlaceholder(this.getW2PathPlaceholder(key as W2SettingKey, defaults));
            }

            if (key === 'focus-mode-manual-list') {
              text.setValue(normalizeLaneList(effective).join(', '));
              text.setPlaceholder(t(W2_UI_KEYS.laneListPlaceholder));
            } else {
              text.setValue(typeof effective === 'string' ? effective : '');
            }

            text.onChange((raw) => {
              const trimmed = raw.trim();

              if (key === 'focus-mode-manual-list') {
                const lanes = normalizeLaneList(trimmed.split(','));

                if (lanes.length) {
                  this.applySettingsUpdate({ [key]: { $set: lanes } } as any);
                } else {
                  this.applySettingsUpdate({ $unset: [key] } as any);
                }

                return;
              }

              if (W2_PATH_KEYS.includes(key as W2SettingKey)) {
                if (!trimmed) {
                  this.applySettingsUpdate({ $unset: [key] } as any);
                  return;
                }

                const checked = normalizeVaultPath(trimmed);

                if (!checked.ok) {
                  reportW2SettingProblem(key, `invalid-path:${checked.reason}`);
                  return;
                }

                this.applySettingsUpdate({ [key]: { $set: checked.value } } as any);
                return;
              }

              if (!trimmed) {
                this.applySettingsUpdate({ $unset: [key] } as any);
                return;
              }

              this.applySettingsUpdate({ [key]: { $set: trimmed } } as any);
            });
          });
        }

        if (local) resetToGlobal();

        break;
      }

      case 'json': {
        setting.addTextArea((text) => {
          text.inputEl.rows = 8;
          text.setValue(formatKanbanCardTemplatesText(effective));
          text.setPlaceholder('[{"id":"example","name":"Example","body":"- [ ] New card"}]');

          text.onChange((raw) => {
            const trimmed = raw.trim();

            if (!trimmed) {
              text.inputEl.removeClass('error');
              this.applySettingsUpdate({ $unset: [key] } as any);
              return;
            }

            const parsed = parseKanbanCardTemplates(trimmed);

            if (parsed.ok === false) {
              text.inputEl.addClass('error');
              reportW2SettingProblem(key, `invalid-card-templates:${parsed.reason}`);
              return;
            }

            text.inputEl.removeClass('error');
            this.applySettingsUpdate({ [key]: { $set: parsed.value } } as any);
          });
        });

        if (local) resetToGlobal();

        break;
      }

      case 'saved-views': {
        if (local) resetToGlobal();
        break;
      }

      case 'subtasks': {
        const normalized = normalizeSubtaskDisplay(effective);

        W2_SUBTASK_FIELDS.forEach((field) => {
          setting.controlEl.createSpan({
            cls: 'kanban-plugin__w2-subtask-label',
            text: t(W2_SUBTASK_LABEL_KEYS[field]),
          });

          setting.addToggle((component) => {
            component.setValue(normalized[field]);

            component.onChange((next) => {
              const current = normalizeSubtaskDisplay(
                this.getW2SettingValue('subtask-display', local).effective
              );
              const updated = { ...current, [field]: next };
              const anyEnabled = W2_SUBTASK_FIELDS.some((name) => updated[name]);

              if (local || anyEnabled) {
                this.applySettingsUpdate({ 'subtask-display': { $set: updated } } as any);
              } else {
                this.applySettingsUpdate({ $unset: ['subtask-display'] } as any);
              }
            });
          });
        });

        if (local) resetToGlobal();

        break;
      }

      default:
        break;
    }
  }

  /** Значения новой настройки: локальное, глобальное и документированный дефолт. */
  private getW2SettingValue(key: W2SettingKey, local: boolean) {
    const [value, globalValue] = this.getSetting(key as keyof KanbanSettings, local);
    const fallback = (getDefaultW2KanbanSettings() as Record<string, unknown>)[key];
    const effective = normalizeW2ControlValue(key, value ?? globalValue ?? fallback);

    return { value, globalValue, fallback, effective } as {
      value: any;
      globalValue: any;
      fallback: any;
      effective: any;
    };
  }

  private getW2ScopeNote(key: W2SettingKey, local: boolean, value: unknown, effective: unknown) {
    const shown = this.describeW2Value(key, effective);

    const label = t(W2_UI_KEYS.currentValue);

    if (!local) return `${label}: ${shown}`;

    return value === undefined
      ? `${label}: ${t(W2_UI_KEYS.globalValue)} (${shown})`
      : `${label}: ${t(W2_UI_KEYS.overriddenOnBoard)} (${shown})`;
  }

  private describeW2Value(key: W2SettingKey, value: unknown): string {
    if (value === undefined || value === null || value === '') return t(W2_UI_KEYS.valueDefault);

    if (typeof value === 'boolean') {
      return value ? t(W2_UI_KEYS.valueEnabled) : t(W2_UI_KEYS.valueDisabled);
    }

    if (Array.isArray(value)) {
      if (key === 'kanban-saved-views') {
        if (!value.length) return t(W2_UI_KEYS.valueEmpty);

        const names = value.map((item) => {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).name === 'string'
          ) {
            return (item as Record<string, string>).name.trim() || t('Unavailable');
          }

          return t('Unavailable');
        });

        return `${value.length}: ${names.join(', ')}`;
      }

      return value.length ? value.join(', ') : t(W2_UI_KEYS.valueEmpty);
    }

    if (typeof value === 'object') {
      const text = key === 'kanban-presets-section-map' ? formatSectionMapText(value) : '';

      return text || t(W2_UI_KEYS.valueEmpty);
    }

    return String(value);
  }

  private getW2PathPlaceholder(
    key: W2SettingKey,
    defaults: ReturnType<typeof getDefaultW2Paths>
  ): string {
    switch (key) {
      case 'kanban-data-folder':
        return defaults.dataFolder;
      case 'kanban-journal-path':
        return defaults.journalPath;
      case 'kanban-reports-folder':
        return defaults.reportsFolder;
      case 'kanban-snapshots-folder':
        return defaults.snapshotsFolder;
      case 'kanban-presets-path':
        return defaults.presetsPath;
      default:
        return '';
    }
  }

  constructBoardStructurePresetSettings(contentEl: HTMLElement) {
    const presets = normalizeBoardStructurePresets(this.plugin.getBoardStructurePresets());
    let pendingPresets = presets;

    contentEl.createEl('h3', { text: t('Board structure presets') });
    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text: t(
        'One preset per line: Name = Lane 1 | Lane 2. Presets are saved to a Markdown file and used only for new boards; existing boards and cards are untouched.'
      ),
    });

    new Setting(contentEl)
      .setName(t('Presets'))
      .setDesc(t('Example: Work = Backlog | In progress | Done'))
      .addTextArea((text) => {
        text.setValue(formatPresetsText(presets));
        text.inputEl.rows = 4;
        text.onChange((value) => {
          pendingPresets = parsePresetsText(value);
        });
      });

    const presetSaveStatus = contentEl.createEl('p', {
      cls: 'setting-item-description',
      attr: { role: 'status', 'aria-live': 'polite' },
    });

    new Setting(contentEl)
      .setName(t('Save preset list'))
      .setDesc(t('Write the preset list to the shared Markdown presets file.'))
      .addButton((button) => {
        button.setButtonText(t('Save')).onClick(async () => {
          try {
            const section = this.plugin.app.workspace.getActiveFile()?.parent?.path;
            await this.plugin.runtime.presets.savePresets(pendingPresets, section);
            presetSaveStatus.setText(t('Preset list saved'));
          } catch (error) {
            console.warn('[Kanban] Could not save board structure presets.', error);
            presetSaveStatus.setText(t('Could not save board structure presets'));
          }
        });
      });

    new Setting(contentEl)
      .setName(t('Folder for new boards'))
      .setDesc(
        t('New boards created from a preset are placed here. Empty means the default location.')
      )
      .addText((text) => {
        text
          .setPlaceholder(t('Default folder'))
          .setValue(this.plugin.settings['board-structure-folder'] || '')
          .onChange((value) => {
            this.applySettingsUpdate({
            'board-structure-folder': { $set: value },
            });
          });
      });

    new Setting(contentEl)
      .setName(t('Context template'))
      .setDesc(t('Short text inserted at the top of new boards created from a preset.'))
      .addTextArea((text) => {
        text.setValue(this.plugin.settings['board-structure-template'] || '');
        text.inputEl.rows = 3;
        text.onChange((value) => {
          this.applySettingsUpdate({
          'board-structure-template': { $set: value },
          });
        });
      });

    new Setting(contentEl)
      .setName(t('Preset for new boards'))
      .setDesc(t('Preset applied by the new board command. Ask means always show the picker.'))
      .addDropdown((dropdown) => {
        dropdown.addOption('', t('Ask'));
        for (const preset of presets) {
          dropdown.addOption(preset.id, preset.name);
        }
        dropdown.setValue(this.plugin.settings['board-structure-default-preset'] || '');
        dropdown.onChange((value) => {
          this.applySettingsUpdate({
          'board-structure-default-preset': { $set: value },
          });
        });
      });
  }

  cleanUp() {
    this.win = null;
    this.settingSourceUpdates = [];
    this.w2SaveStatus = null;
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
  }
}

export class SettingsModal extends Modal {
  view: KanbanView;
  settingsManager: SettingsManager;

  constructor(view: KanbanView, config: SettingsManagerConfig, settings: KanbanSettings) {
    super(view.app);

    this.view = view;
    this.settingsManager = new SettingsManager(view.plugin, config, settings);
  }

  onOpen() {
    const { contentEl, modalEl } = this;

    modalEl.addClass(c('board-settings-modal'));

    this.settingsManager.constructUI(contentEl, this.view.file.basename, true);
  }

  onClose() {
    const { contentEl } = this;

    this.settingsManager.cleanUp();
    contentEl.empty();
  }
}

export class KanbanSettingsTab extends PluginSettingTab {
  plugin: KanbanPlugin;
  settingsManager: SettingsManager;

  constructor(plugin: KanbanPlugin, config: SettingsManagerConfig) {
    super(plugin.app, plugin);
    this.plugin = plugin;
    this.settingsManager = new SettingsManager(plugin, config, plugin.settings);
  }

  display() {
    const { containerEl } = this;

    containerEl.empty();
    containerEl.addClass(c('board-settings-modal'));

    this.settingsManager.constructUI(containerEl, t('For all boards'), false);
  }

  hide() {
    this.settingsManager.cleanUp();
  }
}
