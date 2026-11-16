import { App, FuzzySuggestModal, Modal, Setting } from 'obsidian';

import {
  BoardStructurePreset,
  describePreset,
  findPresetById,
  makePresetId,
  normalizeBoardStructurePresets,
  normalizeContextTemplate,
  normalizeLaneTitles,
  renderBoardContent,
  standardLanePreset,
} from '../helpers/boardStructurePresets';
import { t } from '../lang/helpers';
import { basicFrontmatter } from '../parsers/common';

export type KanbanBoardStructure = 'empty' | 'standard';

export interface BoardStructureChoice {
  /** `empty` / `standard` — встроенные варианты, `preset` — пользовательский. */
  kind: 'empty' | 'standard' | 'preset';
  preset?: BoardStructurePreset;
}

interface BoardStructureOption {
  id: string;
  name: string;
  choice: BoardStructureChoice;
}

export function getBoardStructureOptions(presets: BoardStructurePreset[]): BoardStructureOption[] {
  const options: BoardStructureOption[] = [
    { id: 'empty', name: t('Empty board'), choice: { kind: 'empty' } },
    { id: 'standard', name: t('Board with standard lists'), choice: { kind: 'standard' } },
  ];

  for (const preset of normalizeBoardStructurePresets(presets)) {
    options.push({
      id: `preset:${preset.id}`,
      name: describePreset(preset),
      choice: { kind: 'preset', preset },
    });
  }

  return options;
}

export interface InitialBoardContentOptions {
  presets?: BoardStructurePreset[];
  contextTemplate?: string;
}

/**
 * Содержимое НОВОЙ доски. Пресет применяется только здесь — существующие доски
 * никогда не переписываются, поэтому текст карточек измениться не может.
 */
export function getInitialBoardContent(
  structure: KanbanBoardStructure | BoardStructurePreset,
  options: InitialBoardContentOptions = {}
): string {
  if (typeof structure === 'object' && structure !== null) {
    return renderBoardContent({
      frontmatter: basicFrontmatter,
      lanes: structure.lanes,
      contextTemplate: structure.template || options.contextTemplate || '',
    });
  }

  if (structure === 'standard') {
    const preset = findPresetById(options.presets || [], 'standard') || standardLanePreset;

    return renderBoardContent({
      frontmatter: basicFrontmatter,
      lanes: preset.lanes.map((lane) => translateStandardLane(lane)),
      contextTemplate: options.contextTemplate || '',
    });
  }

  return basicFrontmatter;
}

function translateStandardLane(lane: string): string {
  if (lane === 'Inbox') return t('Inbox');
  if (lane === 'In progress') return t('In progress');
  if (lane === 'Done') return t('Done');

  return lane;
}

export function choiceToPreset(
  choice: BoardStructureChoice,
  presets: BoardStructurePreset[]
): BoardStructurePreset | null {
  if (choice.kind === 'preset' && choice.preset) {
    return normalizeBoardStructurePresets([choice.preset])[0] || null;
  }

  if (choice.kind === 'standard') {
    return (
      findPresetById(normalizeBoardStructurePresets(presets), 'standard') || standardLanePreset
    );
  }

  return null;
}

export type StructureChoiceHandler = (
  structure: KanbanBoardStructure,
  preset: BoardStructurePreset | null
) => void;

export class KanbanStructureModal extends FuzzySuggestModal<BoardStructureOption> {
  private readonly onChoose: StructureChoiceHandler;
  private readonly presets: BoardStructurePreset[];

  constructor(app: App, presets: BoardStructurePreset[], onChoose: StructureChoiceHandler) {
    super(app);
    this.presets = normalizeBoardStructurePresets(presets);
    this.onChoose = onChoose;
    this.setTitle(t('Choose board structure'));
    this.setPlaceholder(t('Search board structure'));
  }

  getItems() {
    return getBoardStructureOptions(this.presets);
  }

  getItemText(item: BoardStructureOption) {
    return item.name;
  }

  onChooseItem(item: BoardStructureOption) {
    const preset = choiceToPreset(item.choice, this.presets);
    const structure: KanbanBoardStructure =
      (item.choice.kind === 'preset' ? 'standard' : item.choice.kind) as KanbanBoardStructure;

    // Для пресета структура передаётся отдельно — так вызывающая сторона
    // отличает «свой набор дорожек» от встроенного стандартного.
    this.onChoose(structure, preset);
  }
}

export interface SaveBoardStructurePresetResult {
  name: string;
  preset: BoardStructurePreset;
}

/** Диалог «сохранить структуру текущей доски как пресет». */
export class SaveBoardStructurePresetModal extends Modal {
  private readonly lanes: string[];
  private readonly existing: BoardStructurePreset[];
  private readonly onSave: (result: SaveBoardStructurePresetResult | null) => void;
  private name = '';
  private errorEl: HTMLElement | null = null;
  private firstInput: HTMLInputElement | null = null;
  private readonly contextTemplate: string;

  constructor(
    app: App,
    lanes: string[],
    existing: BoardStructurePreset[],
    onSave: (result: SaveBoardStructurePresetResult | null) => void,
    contextTemplate = ''
  ) {
    super(app);
    this.lanes = normalizeLaneTitles(lanes);
    this.existing = normalizeBoardStructurePresets(existing);
    this.onSave = onSave;
    this.contextTemplate = normalizeContextTemplate(contextTemplate);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: t('Save board structure as preset') });
    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text: `${t('Lanes')}: ${this.lanes.join(' / ') || '—'}`,
    });

    new Setting(contentEl).setName(t('Preset name')).addText((text) => {
      text.setValue(this.name);
      text.onChange((value) => {
        this.name = value;
      });
      text.inputEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') this.save();
      });
      this.firstInput = text.inputEl;
    });

    this.errorEl = contentEl.createEl('p', { cls: 'mod-warning', text: '' });

    new Setting(contentEl).addButton((button) => {
      button
        .setButtonText(t('Save'))
        .setCta()
        .onClick(() => this.save());
    });

    this.firstInput?.focus();
  }

  private save() {
    if (!this.lanes.length) {
      this.errorEl?.setText(t('This board has no lanes to save'));
      return;
    }

    const name = this.name.trim();
    if (!name) {
      this.errorEl?.setText(t('Please enter a preset name'));
      return;
    }

    const ids = this.existing.map((preset) => preset.id);
    const preset: BoardStructurePreset = {
      id: makePresetId(name, ids),
      name,
      lanes: this.lanes,
    };

    if (this.contextTemplate) preset.template = this.contextTemplate;

    this.onSave({ name, preset });
    this.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}
