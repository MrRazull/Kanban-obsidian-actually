/**
 * B6.6: история изменений доски (undo/redo) поверх снимков markdown.
 *
 * Чистая логика без Obsidian API: состояние иммутабельное, все функции
 * возвращают новое состояние. Это позволяет тестировать undo/redo, лимит,
 * слияние пакетных операций и инвалидацию при внешних изменениях
 * обычными юнит-тестами.
 *
 * Модель:
 *  - снимок — пара markdown-строк `before`/`after` плюс метка и время;
 *  - `knownContent` — последнее содержимое, которое плагин записал сам
 *    (или прочитал при открытии доски). Именно с ним сравнивается файл,
 *    чтобы отличить внешнее изменение от собственной записи;
 *  - при внешнем изменении история полностью инвалидируется: откат на
 *    снимок, сделанный до правки извне, затёр бы чужие изменения.
 */

export interface BoardHistoryEntry {
  /** Markdown доски до изменения. */
  before: string;
  /** Markdown доски после изменения. */
  after: string;
  /** Человекочитаемая метка операции. */
  label: string;
  /** Время изменения (мс). */
  at: number;
}

export interface BoardHistoryState {
  undo: BoardHistoryEntry[];
  redo: BoardHistoryEntry[];
  /** Максимум хранимых undo-снимков. */
  limit: number;
  /** Содержимое, которое плагин записал последним. */
  knownContent: string | null;
  /** Сколько раз история сбрасывалась из-за внешнего изменения. */
  invalidations: number;
}

export interface PushBoardHistoryOptions {
  /** Метка операции; по умолчанию «Изменение доски». */
  label?: string;
  /** Время операции; по умолчанию Date.now(). */
  at?: number;
  /**
   * Окно слияния пакетных операций: если две записи с одинаковой меткой
   * приходят в пределах окна, они считаются одной транзакцией.
   */
  mergeWindowMs?: number;
}

export const defaultBoardHistoryLimit = 50;
export const defaultBoardHistoryMergeWindowMs = 400;
export const defaultBoardChangeLabel = 'Изменение доски';

export interface BoardHistoryStep {
  state: BoardHistoryState;
  entry: BoardHistoryEntry | null;
}

export function normalizeBoardHistoryLimit(limit: unknown): number {
  const parsed = typeof limit === 'number' ? limit : Number.parseInt(String(limit ?? ''), 10);

  if (!Number.isFinite(parsed) || parsed <= 0) return defaultBoardHistoryLimit;

  return Math.min(Math.trunc(parsed), 500);
}

export function createBoardHistory(
  limit: unknown = defaultBoardHistoryLimit,
  knownContent: string | null = null
): BoardHistoryState {
  return {
    undo: [],
    redo: [],
    limit: normalizeBoardHistoryLimit(limit),
    knownContent: typeof knownContent === 'string' ? knownContent : null,
    invalidations: 0,
  };
}

export function canUndoBoardHistory(state: BoardHistoryState | null | undefined): boolean {
  return !!state && state.undo.length > 0;
}

export function canRedoBoardHistory(state: BoardHistoryState | null | undefined): boolean {
  return !!state && state.redo.length > 0;
}

export function boardHistorySize(state: BoardHistoryState | null | undefined): number {
  if (!state) return 0;

  return state.undo.length;
}

/** Запоминает содержимое, которое считается «своим» (записал плагин). */
export function noteBoardHistoryContent(
  state: BoardHistoryState,
  content: string
): BoardHistoryState {
  if (state.knownContent === content) return state;

  return { ...state, knownContent: content };
}

/**
 * Добавляет снимок изменения. Пустое изменение (before === after) не пишется.
 * Новая запись сбрасывает redo-стек.
 */
export function pushBoardHistoryEntry(
  state: BoardHistoryState,
  entry: BoardHistoryEntry,
  options: PushBoardHistoryOptions = {}
): BoardHistoryState {
  const before = typeof entry.before === 'string' ? entry.before : '';
  const after = typeof entry.after === 'string' ? entry.after : '';

  if (before === after) return noteBoardHistoryContent(state, after);

  const label = options.label || entry.label || defaultBoardChangeLabel;
  const at = Number.isFinite(options.at) ? (options.at as number) : Number.isFinite(entry.at) ? entry.at : Date.now();
  const mergeWindowMs = Number.isFinite(options.mergeWindowMs)
    ? (options.mergeWindowMs as number)
    : defaultBoardHistoryMergeWindowMs;

  const last = state.undo[state.undo.length - 1];
  const canMerge =
    mergeWindowMs > 0 && !!last && last.label === label && at - last.at >= 0 && at - last.at <= mergeWindowMs;

  const nextEntry: BoardHistoryEntry = { before, after, label, at };
  const undo = canMerge
    ? [...state.undo.slice(0, -1), { ...last, after, at }]
    : [...state.undo, nextEntry].slice(-state.limit);

  return {
    ...state,
    undo,
    redo: [],
    knownContent: after,
  };
}

/** Шаг назад: возвращает содержимое `before` последнего снимка. */
export function undoBoardHistory(state: BoardHistoryState): BoardHistoryStep {
  const last = state.undo[state.undo.length - 1];

  if (!last) return { state, entry: null };

  return {
    state: {
      ...state,
      undo: state.undo.slice(0, -1),
      redo: [...state.redo, last],
      knownContent: last.before,
    },
    entry: last,
  };
}

/** Шаг вперёд: возвращает содержимое `after` отменённого снимка. */
export function redoBoardHistory(state: BoardHistoryState): BoardHistoryStep {
  const last = state.redo[state.redo.length - 1];

  if (!last) return { state, entry: null };

  return {
    state: {
      ...state,
      undo: [...state.undo, last],
      redo: state.redo.slice(0, -1),
      knownContent: last.after,
    },
    entry: last,
  };
}

/** Полная очистка обоих стеков. */
export function clearBoardHistory(
  state: BoardHistoryState,
  knownContent: string | null = null
): BoardHistoryState {
  return {
    ...state,
    undo: [],
    redo: [],
    knownContent: typeof knownContent === 'string' ? knownContent : state.knownContent,
  };
}

/**
 * Внешнее изменение: история больше не применима (чужие правки нельзя затирать),
 * поэтому стеки очищаются и увеличивается счётчик инвалидаций.
 */
export function invalidateBoardHistory(
  state: BoardHistoryState,
  content: string | null = null
): BoardHistoryState {
  return {
    ...state,
    undo: [],
    redo: [],
    knownContent: typeof content === 'string' ? content : null,
    invalidations: state.invalidations + 1,
  };
}

/**
 * Считаем содержимое изменившимся извне, если оно отличается от того,
 * что плагин записал последним. Пока `knownContent` неизвестен — не гадаем.
 */
export function detectExternalBoardChange(
  state: BoardHistoryState | null | undefined,
  content: unknown
): boolean {
  if (!state || typeof content !== 'string') return false;
  if (state.knownContent === null) return false;

  return content !== state.knownContent;
}

/** Описание последнего действия для подсказки/меню. */
export function describeLastBoardChange(
  state: BoardHistoryState | null | undefined,
  direction: 'undo' | 'redo'
): string | null {
  if (!state) return null;

  const stack = direction === 'undo' ? state.undo : state.redo;
  const last = stack[stack.length - 1];

  return last ? last.label : null;
}
