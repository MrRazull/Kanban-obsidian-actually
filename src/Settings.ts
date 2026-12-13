import update, { Spec } from 'immutability-helper';
import {
  App,
  DropdownComponent,
  Modal,
  PluginSettingTab,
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
import { parseArchiveLimit } from './helpers/archiveLimit';
import {
  BoardStructurePreset,
  formatPresetsText,
  normalizeBoardStructurePresets,
  parsePresetsText,
} from './helpers/boardStructurePresets';
import { CardFilterState } from './helpers/cardFilters';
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
import { type SettingsGroup, createSettingsPanel } from './settings/settingsPanel';
import { renderTaskBindingSettings } from './settings/taskBindingSettings';
import {
  W2KanbanSettings,
  W2SettingDescriptor,
  W2SettingKey,
  W2ViewSettings,
  W2_IMPLEMENTED_SETTING_KEYS,
  W2_SETTINGS_CATALOG,
  W2_SUBTASK_FIELDS,
  W2_SUBTASK_LABEL_KEYS,
  W2_UI_KEYS,
  formatKanbanCardTemplatesText,
  formatSectionMapText,
  getDefaultW2KanbanSettings,
  getDefaultW2Paths,
  getW2SettingDescriptor,
  normalizeBoardStyle,
  normalizeCardCreationDate,
  normalizeLaneList,
  normalizeSubtaskDisplay,
  normalizeVaultPath,
  parseKanbanCardTemplates,
  parseSectionMapText,
  reportW2SettingProblem,
} from './settings/w2Settings';

const numberRegEx = /^\d+(?:\.\d+)?$/;
const PRIMARY_W2_SETTINGS: W2SettingKey[] = [
  'board-style',
  'board-workflow-ui',
  'card-creation-date',
];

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
  // Global only. Do not add these to settingKeyLookup (board frontmatter).
  'task-link-board'?: string;
  'task-link-open'?: string;
  'task-link-done'?: string;
  'task-link-auto'?: boolean;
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
  private resetting = false;
  private readonly settingsWindow = window;

  constructor(plugin: KanbanPlugin, config: SettingsManagerConfig, settings: KanbanSettings) {
    this.app = plugin.app;
    this.plugin = plugin;
    this.config = config;
    this.settings = settings;
    this.acceptedSettings = settings;
  }

  applySettingsUpdate(spec: Spec<KanbanSettings>) {
    if (this.resetting) return;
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
        this.w2SaveStatus?.setText(
          t('Settings were not saved. Reopen this panel to reload saved values.')
        );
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
    if (this.win) this.cleanUp();
    this.win = contentEl.win;
    this.settingSourceUpdates = [];

    contentEl.addClass(c('settings-panel'));
    contentEl.dataset.kanbanSettingsScope = local ? 'board' : 'global';
    contentEl.createEl('h3', { text: heading, cls: c('settings-heading') });
    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text: local
        ? t('These settings will take precedence over the default Kanban board settings.')
        : t(
            'Set the default Kanban board settings. Settings can be overridden on a board-by-board basis.'
          ),
    });
    const onShow = new Map<HTMLElement, () => void>();
    const panel = createSettingsPanel(
      contentEl,
      local,
      onShow,
      (key: keyof KanbanSettings) => {
        if (local && this.settings[key] !== undefined) return 'local';
        return (local ? this.plugin.settings : this.settings)[key] !== undefined
          ? 'global'
          : 'default';
      },
      (group) => {
        this.constructAdvancedSettings(contentEl, local, group, onShow);
        if (!local)
          this.constructBoardStructurePresetSettings(
            group('templates', t('Board structure presets'))
          );
      }
    );
    this.settingSourceUpdates.push(panel.refreshOverrides);
    const primary = panel.group('main', t('Appearance and cards'));
    for (const key of PRIMARY_W2_SETTINGS) {
      const descriptor = getW2SettingDescriptor(key);
      if (descriptor) this.buildW2SettingRow(primary, descriptor, local);
    }
    this.constructCheckboxSetting(primary, local);
    if (!local && this.plugin.runtime?.boardFiles) {
      const links = panel.group('main', 'Привязанные задачи Tasks');
      this.cleanupFns.push(renderTaskBindingSettings(links, this));
    }
    this.w2SaveStatus = contentEl.createEl('p', {
      cls: `setting-item-description ${c('settings-save-status')}`,
      attr: { role: 'status' },
    });
  }

  private addInheritance(setting: Setting, key: keyof KanbanSettings, restore: () => void) {
    const source = addW2ScopeNote(setting, '');
    let control!: HTMLButtonElement;
    setting.addButton((button) => {
      control = button.buttonEl;
      control.addClass(c('settings-inherit'));
      button.setButtonText(t('Use all-board setting')).onClick(() => {
        // Native controls may emit onChange when their displayed value is restored.
        this.resetting = true;
        try {
          restore();
        } finally {
          this.resetting = false;
        }
        this.applySettingsUpdate({ $unset: [key] });
      });
    });
    const refresh = () => {
      const inherited = this.settings[key] === undefined;
      source.setText(t(inherited ? 'Inherits from all boards' : 'Set for this board'));
      setting.settingEl.dataset.kanbanSource = inherited ? 'inherited' : 'board';
      control.hidden = inherited;
    };
    this.settingSourceUpdates.push(refresh);
    refresh();
  }

  private row(container: HTMLElement, key: keyof KanbanSettings) {
    const setting = new Setting(container);
    setting.settingEl.dataset.kanbanSetting = key;
    return setting;
  }

  private toggle(setting: Setting, key: keyof KanbanSettings, local: boolean, fallback = false) {
    const [value, globalValue] = this.getSetting(key, local);
    let input: ToggleComponent;
    setting.addToggle((toggle) => {
      input = toggle;
      toggle.setValue(Boolean(value ?? globalValue ?? fallback));
      toggle.onChange((next) => this.applySettingsUpdate({ [key]: { $set: next } }));
    });
    if (local) {
      this.addInheritance(setting, key, () =>
        input.setValue(Boolean(this.plugin.settings[key] ?? fallback))
      );
    } else {
      addW2ResetButton({ setting, manager: this, key, onReset: () => input.setValue(fallback) });
    }
  }

  private constructCheckboxSetting(contentEl: HTMLElement, local: boolean) {
    const key = 'show-checkboxes';
    this.toggle(
      this.row(contentEl, key)
        .setName(t('Display card checkbox'))
        .setDesc(t('When toggled, a checkbox will be displayed with each card')),
      key,
      local
    );
  }

  // Preact owns the editor subtree. Keep the scope controls outside it, and
  // remount just this editor when the user explicitly reverts its value.
  private listEditor<K extends 'tag-sort' | 'tag-colors' | 'date-colors' | 'metadata-keys'>(
    parent: HTMLElement,
    key: K,
    title: string,
    local: boolean,
    cleanup: (el: HTMLElement) => void,
    render: (el: HTMLElement, value: KanbanSettings[K]) => void
  ) {
    const wrapper = parent.createDiv({ cls: c('settings-list') });
    wrapper.dataset.kanbanSetting = key;
    wrapper.dataset.searchLabel = title;
    const editor = new Setting(wrapper).settingEl;
    const inherited = () => (key === 'metadata-keys' ? undefined : this.plugin.settings[key]);
    render(editor, this.settings[key] ?? (local ? inherited() : undefined));
    this.cleanupFns.push(() => cleanup(editor));
    if (local) {
      const footer = new Setting(wrapper);
      footer.settingEl.addClass(c('settings-list-source'));
      this.addInheritance(footer, key, () => {
        cleanup(editor);
        render(editor, inherited());
      });
    }
  }

  private constructAdvancedSettings(
    contentEl: HTMLElement,
    local: boolean,
    group: SettingsGroup,
    onShow: Map<HTMLElement, () => void>
  ) {
    const lists = group('board', t('Board columns'));
    const cards = group('cards', t('Editing cards'));
    const archive = group('archive', t('Archive limits'));
    const notes = group('templates', t('Notes from cards'));
    const tags = group('cards', t('Tags'));
    const dates = group('dates', t('Date & Time'));
    const inline = group('cards', t('Inline Metadata'));
    const metadata = group('cards', t('Linked Page Metadata'));
    const buttons = group('board', t('Board Header Buttons'));

    const inherit = (setting: Setting, key: keyof KanbanSettings, restore: () => void) => {
      if (local) this.addInheritance(setting, key, restore);
    };

    this.row(cards, 'new-line-trigger')
      .setName(t('New line trigger'))
      .setDesc(
        t(
          'Select whether Enter or Shift+Enter creates a new line. The opposite of what you choose will create and complete editing of cards and lists.'
        )
      )
      .then((setting) => {
        setting.addDropdown((dropdown) => {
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
          inherit(setting, 'new-line-trigger', () => {
            dropdown.setValue(this.plugin.settings['new-line-trigger'] || 'shift-enter');
          });
        });
      });

    this.row(cards, 'new-card-insertion-method')
      .setName(t('Prepend / append new cards'))
      .setDesc(
        t('This setting controls whether new cards are added to the beginning or end of the list.')
      )
      .then((setting) => {
        setting.addDropdown((dropdown) => {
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
          inherit(setting, 'new-card-insertion-method', () => {
            dropdown.setValue(this.plugin.settings['new-card-insertion-method'] || 'append');
          });
        });
      });

    this.toggle(
      this.row(lists, 'hide-card-count')
        .setName(t('Hide card counts in list titles'))
        .setDesc(t('When toggled, card counts are hidden from the list title')),
      'hide-card-count',
      local
    );

    this.row(lists, 'lane-width')
      .setName(t('List width'))
      .setDesc(t('Enter a number to set the list width in pixels.'))
      .then((setting) => {
        setting.addText((text) => {
          const [value, globalValue] = this.getSetting('lane-width', local);

          text.inputEl.setAttr('type', 'number');
          text.inputEl.placeholder = String(globalValue || 272);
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
          inherit(setting, 'lane-width', () => {
            text.inputEl.removeClass('error');
            text.setValue('');
          });
        });
      });

    this.toggle(
      this.row(lists, 'full-list-lane-width').setName(t('Expand lists to full width in list view')),
      'full-list-lane-width',
      local
    );

    this.row(archive, 'max-archive-size')
      .setName(t('Maximum number of archived cards'))
      .setDesc(
        t(
          "Archived cards can be viewed in markdown mode. This setting will begin removing old cards once the limit is reached. Setting this value to -1 will allow a board's archive to grow infinitely."
        )
      )
      .then((setting) => {
        const [value, globalValue] = this.getSetting('max-archive-size', local);
        const error = setting.descEl.createDiv({
          cls: c('settings-error'),
          attr: { role: 'status' },
        });
        setting.addText((text) => {
          // A number input converts partially typed '-' to an empty string.
          // Keep raw text so invalid input never removes an existing limit.
          text.setValue(String(value ?? '')).setPlaceholder(String(globalValue ?? -1));
          const invalid = (bad: boolean) => {
            text.inputEl.toggleClass('error', bad);
            text.inputEl.setAttribute('aria-invalid', String(bad));
            error.setText(
              bad
                ? t('Enter a whole number from −1 upwards. The previous limit still applies.')
                : ''
            );
          };
          text.onChange((raw) => {
            const trimmed = raw.trim();
            const parsed = parseArchiveLimit(trimmed);
            invalid(Boolean(trimmed) && parsed === undefined);
            if (!trimmed) this.applySettingsUpdate({ $unset: ['max-archive-size'] });
            else if (parsed !== undefined)
              this.applySettingsUpdate({ 'max-archive-size': { $set: parsed } });
          });
          inherit(setting, 'max-archive-size', () => {
            text.setValue('');
            invalid(false);
          });
        });
      });

    // Do not enumerate folders or templates until their fields are actually shown.
    let listsForNotes: ReturnType<typeof getListOptions> | undefined;
    const choices = () => (listsForNotes ??= getListOptions(this.app));

    this.row(notes, 'new-note-template')
      .setName(t('Note template'))
      .setDesc(t('This template will be used when creating new notes from Kanban cards.'))
      .then((setting) => {
        let reset: () => void;
        onShow.set(setting.settingEl, () => {
          const { templateFiles, templateWarning } = choices();
          reset = createSearchSelect({
            choices: templateFiles,
            key: 'new-note-template',
            warningText: templateWarning,
            local,
            placeHolderStr: t('No template'),
            manager: this,
          })(setting);
        });
        inherit(setting, 'new-note-template', () => reset?.());
      });

    this.row(notes, 'new-note-folder')
      .setName(t('Note folder'))
      .setDesc(
        t(
          'Notes created from Kanban cards will be placed in this folder. If blank, they will be placed in the default location for this vault.'
        )
      )
      .then((setting) => {
        let reset: () => void;
        onShow.set(setting.settingEl, () => {
          const { vaultFolders } = choices();
          reset = createSearchSelect({
            choices: vaultFolders,
            key: 'new-note-folder',
            local,
            placeHolderStr: t('Default folder'),
            manager: this,
          })(setting);
        });
        inherit(setting, 'new-note-folder', () => reset?.());
      });

    this.toggle(
      this.row(tags, 'move-tags')
        .setName(t('Move tags to card footer'))
        .setDesc(
          t("When toggled, tags will be displayed in the card's footer instead of the card's body.")
        ),
      'move-tags',
      local
    );

    this.row(tags, 'tag-action')
      .setName(t('Tag click action'))
      .setDesc(
        t(
          'This setting controls whether clicking the tags displayed below the card title opens the Obsidian search or the Kanban board search.'
        )
      )
      .then((setting) => {
        setting.addDropdown((dropdown) => {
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
          inherit(setting, 'tag-action', () => {
            dropdown.setValue(this.plugin.settings['tag-action'] || 'obsidian');
          });
        });
      });

    this.listEditor(
      tags,
      'tag-sort',
      t('Tag sort order'),
      local,
      cleanUpTagSortSettings,
      (el, value) => {
        const keys: TagSortSetting[] = ((value || []) as TagSort[]).map((k) => {
          return {
            ...TagSortSettingTemplate,
            id: generateInstanceId(),
            data: k,
          };
        });

        renderTagSortSettings(el, contentEl, keys, (keys: TagSortSetting[]) =>
          this.applySettingsUpdate({
            'tag-sort': {
              $set: keys.map((k) => k.data),
            },
          })
        );
      }
    );

    this.listEditor(tags, 'tag-colors', t('Tag colors'), local, cleanUpTagSettings, (el, value) => {
      const keys: TagColorSetting[] = ((value || []) as TagColor[]).map((k) => {
        return {
          ...TagColorSettingTemplate,
          id: generateInstanceId(),
          data: k,
        };
      });

      renderTagSettings(el, keys, (keys: TagColorSetting[]) =>
        this.applySettingsUpdate({
          'tag-colors': {
            $set: keys.map((k) => k.data),
          },
        })
      );
    });

    this.toggle(
      this.row(dates, 'move-dates')
        .setName(t('Move dates to card footer'))
        .setDesc(
          t(
            "When toggled, dates will be displayed in the card's footer instead of the card's body."
          )
        ),
      'move-dates',
      local
    );

    this.row(dates, 'date-trigger')
      .setName(t('Date trigger'))
      .setDesc(t('When this is typed, it will trigger the date selector'))
      .then((setting) => {
        setting.addText((text) => {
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
          inherit(setting, 'date-trigger', () => {
            text.setValue(this.plugin.settings['date-trigger'] || '');
          });
        });
      });

    this.row(dates, 'time-trigger')
      .setName(t('Time trigger'))
      .setDesc(t('When this is typed, it will trigger the time selector'))
      .then((setting) => {
        setting.addText((text) => {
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
          inherit(setting, 'time-trigger', () => {
            text.setValue(this.plugin.settings['time-trigger'] || '');
          });
        });
      });

    const dateFormat =
      this.settings['date-format'] ||
      (local && this.plugin.settings['date-format']) ||
      getDefaultDateFormat(this.app);
    const timeFormat =
      this.settings['time-format'] ||
      (local && this.plugin.settings['time-format']) ||
      getDefaultTimeFormat(this.app);
    const format = (
      parent: HTMLElement,
      key: 'date-format' | 'time-format' | 'date-display-format' | 'archive-date-format',
      name: string,
      defaultFormat: string,
      description?: string
    ) => {
      const setting = this.row(parent, key).setName(name);
      setting.addMomentFormat((mf) => {
        setting.descEl.appendChild(
          createFragment((frag) => {
            if (description) {
              frag.appendText(description);
              frag.createEl('br');
            }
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
          })
        );
        const [value, globalValue] = this.getSetting(key, local);
        mf.setPlaceholder(defaultFormat);
        mf.setDefaultFormat(defaultFormat);
        if (value || globalValue) mf.setValue((value || globalValue) as string);
        mf.onChange((next) =>
          this.applySettingsUpdate(next ? { [key]: { $set: next } } : { $unset: [key] })
        );
        inherit(setting, key, () => mf.setValue(this.plugin.settings[key] || ''));
      });
    };
    format(
      dates,
      'date-format',
      t('Date format'),
      getDefaultDateFormat(this.app),
      t('This format will be used when saving dates in markdown.')
    );
    format(dates, 'time-format', t('Time format'), getDefaultTimeFormat(this.app));
    format(
      dates,
      'date-display-format',
      t('Date display format'),
      dateFormat,
      t('This format will be used when displaying dates in Kanban cards.')
    );

    this.toggle(
      this.row(dates, 'show-relative-date')
        .setName(t('Show relative date'))
        .setDesc(
          t(
            "When toggled, cards will display the distance between today and the card's date. eg. 'In 3 days', 'A month ago'. Relative dates will not be shown for dates from the Tasks and Dataview plugins."
          )
        ),
      'show-relative-date',
      local
    );

    this.toggle(
      this.row(dates, 'link-date-to-daily-note')
        .setName(t('Link dates to daily notes'))
        .setDesc(t('When toggled, dates will link to daily notes. Eg. [[2021-04-26]]')),
      'link-date-to-daily-note',
      local
    );

    this.listEditor(
      dates,
      'date-colors',
      t('Display date colors'),
      local,
      cleanUpDateSettings,
      (el, value) => {
        const keys: DateColorSetting[] = ((value || []) as DateColor[]).map((k) => {
          return {
            ...DateColorSettingTemplate,
            id: generateInstanceId(),
            data: k,
          };
        });

        renderDateSettings(
          el,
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
      }
    );

    const stamps = group('archive', t('Archive dates'));

    this.toggle(
      this.row(stamps, 'archive-with-date')
        .setName(t('Add date and time to archived cards'))
        .setDesc(
          t(
            'When toggled, the current date and time will be added to the card title when it is archived. Eg. - [ ] 2021-05-14 10:00am My card title'
          )
        ),
      'archive-with-date',
      local
    );

    this.toggle(
      this.row(stamps, 'append-archive-date')
        .setName(t('Add archive date/time after card title'))
        .setDesc(
          t(
            'When toggled, the archived date/time will be added after the card title, e.g.- [ ] My card title 2021-05-14 10:00am. By default, it is inserted before the title.'
          )
        ),
      'append-archive-date',
      local
    );

    this.row(stamps, 'archive-date-separator')
      .setName(t('Archive date/time separator'))
      .setDesc(t('This will be used to separate the archived date/time from the title'))
      .then((setting) => {
        setting.addText((text) => {
          const [value, globalValue] = this.getSetting('archive-date-separator', local);

          text.inputEl.placeholder = String(globalValue ?? '');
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
          inherit(setting, 'archive-date-separator', () => {
            text.setValue('');
          });
        });
      });

    format(
      stamps,
      'archive-date-format',
      t('Archive date/time format'),
      `${dateFormat} ${timeFormat}`
    );

    this.row(dates, 'date-picker-week-start')
      .setName(t('Calendar: first day of week'))
      .setDesc(t('Override which day is used as the start of the week'))
      .then((setting) => {
        setting.addDropdown((dropdown) => {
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
          inherit(setting, 'date-picker-week-start', () => {
            dropdown.setValue(this.plugin.settings['date-picker-week-start']?.toString() || '');
          });
        });
      });

    this.row(inline, 'inline-metadata-position')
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
        });
        if (local) {
          this.addInheritance(s, 'inline-metadata-position', () =>
            input.setValue(
              this.plugin.settings['inline-metadata-position'] || defaultMetadataPosition
            )
          );
        } else {
          addW2ResetButton({
            setting: s,
            manager: this,
            key: 'inline-metadata-position',
            onReset: () => input.setValue(defaultMetadataPosition),
          });
        }
      });

    this.toggle(
      this.row(inline, 'move-task-metadata')
        .setName(t('Move task data to card footer'))
        .setDesc(
          t(
            "When toggled, task data (from the Tasks plugin) will be displayed in the card's footer instead of the card's body."
          )
        ),
      'move-task-metadata',
      local
    );

    metadata.createEl('p', {
      cls: c('metadata-setting-desc'),
      text: t(
        'Display metadata for the first note linked within a card. Specify which metadata keys to display below. An optional label can be provided, and labels can be hidden altogether.'
      ),
    });

    if (local)
      metadata.createEl('p', {
        cls: 'setting-item-description',
        text: t('Fields on this board are added to the shared fields.'),
      });
    this.listEditor(
      metadata,
      'metadata-keys',
      t('Linked Page Metadata'),
      local,
      cleanupMetadataSettings,
      (el, value) => {
        el.addClass(c('draggable-setting-container'));
        const keys: MetadataSetting[] = ((value as DataKey[]) || ([] as DataKey[])).map((k) => {
          return {
            ...MetadataSettingTemplate,
            id: generateInstanceId(),
            data: k,
            win: getParentWindow(contentEl),
          };
        });

        renderMetadataSettings(el, contentEl, keys, (keys: MetadataSetting[]) =>
          this.applySettingsUpdate({
            'metadata-keys': {
              $set: keys.map((k) => k.data),
            },
          })
        );
      }
    );

    this.toggle(
      this.row(buttons, 'show-add-list').setName(t('Add a list')),
      'show-add-list',
      local,
      true
    );

    this.toggle(
      this.row(buttons, 'show-archive-all').setName(t('Archive completed cards')),
      'show-archive-all',
      local,
      true
    );

    this.toggle(
      this.row(buttons, 'show-view-as-markdown').setName(t('Open as markdown')),
      'show-view-as-markdown',
      local,
      true
    );

    this.toggle(
      this.row(buttons, 'show-board-settings').setName(t('Open board settings')),
      'show-board-settings',
      local,
      true
    );

    this.toggle(
      this.row(buttons, 'show-search').setName(t('Search...')),
      'show-search',
      local,
      true
    );

    this.toggle(
      this.row(buttons, 'show-set-view').setName(t('Board view')),
      'show-set-view',
      local,
      true
    );

    this.constructW2Settings(group, local);
    const debug = group('system', t('Debug'));
    this.toggle(
      this.row(debug, 'debug-logging')
        .setName(t('Debug logging'))
        .setDesc(
          t(
            'When toggled, the plugin will print detailed diagnostic logs to the developer console (Ctrl+Shift+I). Useful for troubleshooting the Note folder dropdown and other Choices.js-related issues. Off by default.'
          )
        ),
      'debug-logging',
      local
    );
  }

  private constructW2Settings(group: SettingsGroup, local: boolean) {
    const storage = group('system', t('Storage and paths'));
    const presets = group('templates', t('Structure presets'));
    const display = group('board', t('Board display'));
    const deadlines = group('dates', t('Creation dates and deadlines'));
    const archive = group('archive', t('Archive completed cards'));
    const cards = group('cards', t('Card appearance'));
    for (const descriptor of W2_SETTINGS_CATALOG) {
      const key = descriptor.key;
      if (!W2_IMPLEMENTED_SETTING_KEYS.includes(key) || PRIMARY_W2_SETTINGS.includes(key)) continue;
      const target =
        key === 'archive-done-auto' || key === 'archive-done-after-days'
          ? archive
          : key === 'subtask-display' || key === 'card-color-by-priority'
            ? cards
            : key === 'lane-overdue-counter' || key === 'lane-overdue-threshold-days'
              ? deadlines
              : { storage, presets, display, dates: deadlines }[descriptor.group];
      this.buildW2SettingRow(target, descriptor, local);
    }
  }

  private buildW2SettingRow(
    contentEl: HTMLElement,
    descriptor: W2SettingDescriptor,
    local: boolean
  ) {
    const key = descriptor.key;
    const { fallback, effective } = this.getW2SettingValue(key, local);
    const setting = this.row(contentEl, key)
      .setName(t(descriptor.labelKey))
      .setDesc(t(descriptor.descKey));
    const inherited = () => normalizeW2ControlValue(key, this.plugin.settings[key] ?? fallback);
    let restore: () => void = () => {};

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
        restore = () => toggle.setValue(Boolean(inherited()));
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
        restore = () => dropdown.setValue(String(inherited() ?? ''));
        break;
      }

      case 'number': {
        setting.addText((text) => {
          text.inputEl.type = 'number';
          text.inputEl.min = String(descriptor.min ?? 0);
          text.setValue(effective === undefined || effective === null ? '' : String(effective));
          restore = () => text.setValue(String(inherited() ?? ''));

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

        break;
      }

      case 'text': {
        if (key === 'kanban-presets-section-map') {
          setting.addTextArea((text) => {
            text.inputEl.rows = 3;
            text.setValue(formatSectionMapText(effective));
            text.setPlaceholder(t(W2_UI_KEYS.sectionMapPlaceholder));
            restore = () => text.setValue(formatSectionMapText(inherited()));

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
              restore = () => text.setValue(normalizeLaneList(inherited()).join(', '));
            } else {
              text.setValue(typeof effective === 'string' ? effective : '');
              restore = () => text.setValue(String(inherited() ?? ''));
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

        break;
      }

      case 'json': {
        setting.addTextArea((text) => {
          text.inputEl.rows = 8;
          text.setValue(formatKanbanCardTemplatesText(effective));
          text.setPlaceholder('[{"id":"example","name":"Example","body":"- [ ] New card"}]');
          restore = () => {
            text.inputEl.removeClass('error');
            text.setValue(formatKanbanCardTemplatesText(inherited()));
          };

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

        break;
      }

      case 'saved-views': {
        const names = addW2ScopeNote(setting, this.describeW2Value(key, effective));
        restore = () => names.setText(this.describeW2Value(key, inherited()));
        break;
      }

      case 'subtasks': {
        const normalized = normalizeSubtaskDisplay(effective);
        const inputs: ToggleComponent[] = [];
        restore = () => {
          const values = normalizeSubtaskDisplay(inherited());
          inputs.forEach((input, index) => input.setValue(values[W2_SUBTASK_FIELDS[index]]));
        };
        W2_SUBTASK_FIELDS.forEach((field) => {
          setting.controlEl.createSpan({
            cls: 'kanban-plugin__w2-subtask-label',
            text: t(W2_SUBTASK_LABEL_KEYS[field]),
          });

          setting.addToggle((component) => {
            inputs.push(component);
            component.toggleEl.setAttribute('aria-label', t(W2_SUBTASK_LABEL_KEYS[field]));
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

        break;
      }

      default:
        break;
    }
    if (local) this.addInheritance(setting, key, restore);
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
    const editor = contentEl.createDiv({ cls: c('settings-presets') });
    editor.dataset.kanbanSetting = 'board-structure-presets';
    editor.dataset.searchLabel = [
      t('Presets'),
      t('Save preset list'),
      t('Write the preset list to the shared Markdown presets file.'),
    ].join(' ');
    let reloadOptions: (next: BoardStructurePreset[]) => void;
    editor.createEl('p', {
      cls: 'setting-item-description',
      text: t(
        'One preset per line: Name = Lane 1 | Lane 2. Presets are saved to a Markdown file and used only for new boards; existing boards and cards are untouched.'
      ),
    });

    new Setting(editor)
      .setName(t('Presets'))
      .setDesc(t('Example: Work = Backlog | In progress | Done'))
      .addTextArea((text) => {
        text.setValue(formatPresetsText(presets));
        text.inputEl.rows = 4;
        text.onChange((value) => {
          pendingPresets = parsePresetsText(value);
          presetSaveStatus.setText(t('Save the list to apply these changes.'));
        });
      });

    const presetSaveStatus = editor.createEl('p', {
      cls: 'setting-item-description',
      attr: { role: 'status', 'aria-live': 'polite' },
    });

    new Setting(editor)
      .setName(t('Save preset list'))
      .setDesc(t('Write the preset list to the shared Markdown presets file.'))
      .addButton((button) => {
        button.setButtonText(t('Save preset list')).onClick(async () => {
          try {
            const section = this.plugin.app.workspace.getActiveFile()?.parent?.path;
            const submitted = pendingPresets;
            await this.plugin.runtime.presets.savePresets(submitted, section);
            reloadOptions(submitted);
            if (pendingPresets === submitted) presetSaveStatus.setText(t('Preset list saved'));
          } catch (error) {
            console.warn('[Kanban] Could not save board structure presets.', error);
            presetSaveStatus.setText(t('Could not save board structure presets'));
          }
        });
      });

    this.row(contentEl, 'board-structure-folder')
      .setName(t('Folder for new boards'))
      .setDesc(
        t('New boards created from a preset are placed here. Empty means the default location.')
      )
      .addText((text) => {
        text
          .setPlaceholder(t('Default folder'))
          .setValue(this.settings['board-structure-folder'] || '')
          .onChange((value) => {
            this.applySettingsUpdate({
              'board-structure-folder': { $set: value },
            });
          });
      });

    this.row(contentEl, 'board-structure-template')
      .setName(t('Context template'))
      .setDesc(t('Short text inserted at the top of new boards created from a preset.'))
      .addTextArea((text) => {
        text.setValue(this.settings['board-structure-template'] || '');
        text.inputEl.rows = 3;
        text.onChange((value) => {
          this.applySettingsUpdate({
            'board-structure-template': { $set: value },
          });
        });
      });

    this.row(contentEl, 'board-structure-default-preset')
      .setName(t('Preset for new boards'))
      .setDesc(t('Preset applied by the new board command. Ask means always show the picker.'))
      .addDropdown((dropdown) => {
        reloadOptions = (next) => {
          dropdown.selectEl.empty();
          dropdown.addOption('', t('Ask'));
          for (const preset of next) dropdown.addOption(preset.id, preset.name);
          const selected = this.settings['board-structure-default-preset'];
          dropdown.setValue(next.some((item) => item.id === selected) ? selected : '');
        };
        reloadOptions(presets);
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
