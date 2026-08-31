import { App, FuzzySuggestModal } from 'obsidian';

import { t } from '../lang/helpers';
import { basicFrontmatter } from '../parsers/common';

export type KanbanBoardStructure = 'empty' | 'standard';

interface BoardStructureOption {
  id: KanbanBoardStructure;
  name: string;
}

const boardStructureOptions: BoardStructureOption[] = [
  { id: 'empty', name: t('Empty board') },
  { id: 'standard', name: t('Board with standard lists') },
];

export function getInitialBoardContent(structure: KanbanBoardStructure) {
  if (structure === 'standard') {
    return [
      basicFrontmatter,
      `## ${t('Inbox')}`,
      '',
      `## ${t('In progress')}`,
      '',
      `## ${t('Done')}`,
      '',
    ].join('\n');
  }

  return basicFrontmatter;
}

export class KanbanStructureModal extends FuzzySuggestModal<BoardStructureOption> {
  private readonly onChoose: (structure: KanbanBoardStructure) => void;

  constructor(app: App, onChoose: (structure: KanbanBoardStructure) => void) {
    super(app);
    this.onChoose = onChoose;
    this.setTitle(t('Choose board structure'));
    this.setPlaceholder(t('Search board structure'));
  }

  getItems() {
    return boardStructureOptions;
  }

  getItemText(item: BoardStructureOption) {
    return item.name;
  }

  onChooseItem(item: BoardStructureOption) {
    this.onChoose(item.id);
  }
}
