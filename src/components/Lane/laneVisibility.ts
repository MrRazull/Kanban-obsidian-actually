/**
 * W2 поток C: фокус-режим и счётчик просрочки — чистая логика.
 *
 * Чистые функции без DOM/Obsidian — покрыты `tests/w2-view.test.ts`.
 * Состояние (какие лейны развернул пользователь) живёт только в памяти
 * компонента и никогда не пишется в файл доски (D41, D31).
 */

export type FocusMode = 'off' | 'collapse' | 'hide';

export const FOCUS_MODES: FocusMode[] = ['off', 'collapse', 'hide'];

export interface FocusCardSource {
  checked: boolean;
  checkChar: string;
  /** Completion from Tasks status settings, including cancellation. */
  completed?: boolean;
  /** ISO `YYYY-MM-DD` из метаданных, если есть. */
  dateISO?: string | null;
}

export interface FocusLaneSource {
  id: string;
  cards: FocusCardSource[];
}

export interface FocusVisibility {
  mode: FocusMode;
  total: number;
  visible: string[];
  hidden: string[];
  collapsed: string[];
  hiddenCount: number;
  banner: boolean;
}

export function normalizeFocusMode(value: unknown): FocusMode {
  return typeof value === 'string' && (FOCUS_MODES as string[]).includes(value)
    ? (value as FocusMode)
    : 'off';
}

export function normalizeOverdueThreshold(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return value < 0 ? 0 : Math.floor(value);
}

/** Карточка «активна», пока не отмечена выполненной. */
export function isActiveCard(card: FocusCardSource): boolean {
  if (card.completed !== undefined) return !card.completed;
  return !card.checked && card.checkChar.trim() === '';
}

export function hasActiveCards(lane: FocusLaneSource): boolean {
  return lane.cards.some(isActiveCard);
}

/**
 * Какие колонки показывать/сворачивать в фокус-режиме.
 *
 * @param lanes       лейны в исходном порядке
 * @param mode        `off | collapse | hide`
 * @param expandedIds id лейнов, которые пользователь развернул вручную (память)
 * @param showAll     пользователь нажал «показать все» (память)
 */
export function computeFocusVisibility(
  lanes: FocusLaneSource[],
  mode: FocusMode,
  expandedIds: string[] = [],
  showAll = false
): FocusVisibility {
  const total = lanes.length;
  const allIds = lanes.map((lane) => lane.id);

  if (mode === 'off' || total === 0) {
    return {
      mode: 'off',
      total,
      visible: allIds,
      hidden: [],
      collapsed: [],
      hiddenCount: 0,
      banner: false,
    };
  }

  const expanded = new Set(expandedIds);
  const idleLaneIds = lanes.filter((lane) => !hasActiveCards(lane)).map((lane) => lane.id);

  if (mode === 'collapse') {
    return {
      mode,
      total,
      visible: allIds,
      hidden: [],
      collapsed: idleLaneIds.filter((id) => !expanded.has(id)),
      hiddenCount: 0,
      banner: false,
    };
  }

  const hidden = showAll ? [] : idleLaneIds.filter((id) => !expanded.has(id));

  return {
    mode,
    total,
    visible: allIds.filter((id) => !hidden.includes(id)),
    hidden,
    collapsed: [],
    hiddenCount: hidden.length,
    banner: total > 0,
  };
}

export function focusBannerText(visibility: FocusVisibility, template = 'Показаны {shown} из {total} колонок'): string {
  const shown = visibility.total - visibility.hiddenCount;

  return template.replace('{shown}', String(shown)).replace('{total}', String(visibility.total));
}

function parseISODate(dateISO: string | null | undefined): number | null {
  if (!dateISO || !/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return null;

  const [year, month, day] = dateISO.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);

  const date = new Date(utc);
  return Number.isNaN(utc) || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ? null : utc;
}

/** Tasks due date belongs to the parent card's first line, not a subtask. */
export function getCardDueDateISO(titleRaw: string, fallback?: string | null): string | null {
  const match = /[📅📆🗓] *(\d{4}-\d{2}-\d{2})/u.exec(titleRaw.split(/\r?\n/, 1)[0]);
  const date = match ? match[1] : fallback;
  return parseISODate(date) === null ? null : date;
}

/**
 * «Просрочено» = срок раньше (сегодня − thresholdDays). Дни считаются в UTC по
 * ISO-датам, поэтому локальная зона и время не влияют на результат.
 */
export function isOverdue(
  dateISO: string | null | undefined,
  todayISO: string,
  thresholdDays = 0
): boolean {
  const due = parseISODate(dateISO);
  const today = parseISODate(todayISO);

  if (due === null || today === null) return false;

  const cutoff = today - normalizeOverdueThreshold(thresholdDays) * 86_400_000;

  return due < cutoff;
}

export function countOverdueCards(
  cards: FocusCardSource[],
  todayISO: string,
  thresholdDays = 0
): number {
  let count = 0;

  for (const card of cards) {
    if (!isActiveCard(card)) continue;
    if (isOverdue(card.dateISO, todayISO, thresholdDays)) count += 1;
  }

  return count;
}

export function formatOverdueLabel(count: number, template = 'просрочено {count}'): string {
  return template.replace('{count}', String(count));
}
