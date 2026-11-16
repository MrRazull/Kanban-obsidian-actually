/**
 * K10: единая семантика статусов задач.
 *
 * Раньше «карточка уже завершена» определялось сравнением с ОДНИМ символом
 * (`getTaskStatusDone()`, первый DONE из настроек Tasks). Поэтому карточки с
 * другим DONE-символом (например `v` в кастомной схеме) не архивировались и не
 * считались выполненными, а TODO/IN_PROGRESS/CANCELLED/неизвестный символ при
 * включённом Tasks могли трактоваться как выполненные.
 *
 * Здесь два разных вопроса разделены явно:
 *  - каким символом отмечать НОВОЕ завершение (по-прежнему один символ Tasks);
 *  - завершена ли карточка уже сейчас (любой зарегистрированный DONE-символ).
 */

export const DEFAULT_DONE_SYMBOLS = ['x', 'X'] as const;

export interface TaskStatusLike {
  symbol?: string;
  type?: string;
}

export interface TaskStatusSettingsLike {
  coreStatuses?: TaskStatusLike[];
  customStatuses?: TaskStatusLike[];
}

/** Все символы, означающие «завершено», из настроек Tasks (или дефолт x/X). */
export const collectDoneSymbols = (settings?: TaskStatusSettingsLike | null): string[] => {
  const statuses = [...(settings?.coreStatuses || []), ...(settings?.customStatuses || [])];

  const doneSymbols = statuses
    .filter((status) => status?.type === 'DONE' && typeof status.symbol === 'string')
    .map((status) => status.symbol as string);

  if (!settings) {
    return [...DEFAULT_DONE_SYMBOLS];
  }

  // `x`/`X` остаются завершением всегда: так Obsidian понимает чекбокс по умолчанию.
  return [...new Set([...doneSymbols, ...DEFAULT_DONE_SYMBOLS])];
};

export type CheckCharKind = 'done' | 'cancelled' | 'open';

/** B6.4: символы «отменено» из настроек Tasks (по умолчанию `-`). */
export const collectCancelledSymbols = (
  settings?: TaskStatusSettingsLike | null,
  fallback: string[] = ['-']
): string[] => {
  const statuses = [...(settings?.coreStatuses || []), ...(settings?.customStatuses || [])];

  const cancelled = statuses
    .filter((status) => status?.type === 'CANCELLED' && typeof status.symbol === 'string')
    .map((status) => status.symbol as string);

  return [...new Set([...cancelled, ...fallback])];
};

/** Статус карточки по её чек-символу. Неизвестный символ — не «done». */
export const getCheckCharKind = (
  checkChar: string | undefined | null,
  doneSymbols: string[],
  cancelledSymbols: string[] = ['-']
): CheckCharKind => {
  const symbol = checkChar || ' ';

  if (doneSymbols.includes(symbol)) {
    return 'done';
  }

  if (cancelledSymbols.includes(symbol)) {
    return 'cancelled';
  }

  return 'open';
};

export const isDoneSymbol = (
  checkChar: string | undefined | null,
  doneSymbols: string[]
): boolean => getCheckCharKind(checkChar, doneSymbols) === 'done';