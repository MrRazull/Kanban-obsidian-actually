/**
 * B6.4: память выбранного фильтра на время сессии.
 *
 * Зачем: сохранённый пресет живёт в настройках view (layout Obsidian), а layout
 * у нового листа может быть пустым. Чтобы «закрыл доску → открыл снова» внутри
 * одной сессии возвращал тот же пресет, держим маленькую карту по пути доски.
 * Ничего не пишет на диск и не трогает файл доски — только память процесса.
 */
import type { CardFilterState } from './cardFilters';
import { EMPTY_CARD_FILTER, isCardFilterActive } from './cardFilters';

const viewFilters = new Map<string, CardFilterState>();

export const rememberCardFilter = (boardPath: string | undefined, filter: CardFilterState): void => {
  if (!boardPath) return;

  if (isCardFilterActive(filter)) {
    viewFilters.set(boardPath, { ...filter });
    return;
  }

  viewFilters.delete(boardPath);
};

export const recallCardFilter = (boardPath: string | undefined): CardFilterState => {
  if (!boardPath) return { ...EMPTY_CARD_FILTER };

  const stored = viewFilters.get(boardPath);

  return stored ? { ...stored } : { ...EMPTY_CARD_FILTER };
};

/** Только для тестов/диагностики: сколько досок помнит фильтр в этой сессии. */
export const cardFilterMemorySize = (): number => viewFilters.size;