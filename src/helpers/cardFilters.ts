/**
 * B6.4: сохранённые фильтры-пресеты поверх существующего поиска.
 *
 * Здесь только чистая логика: что такое «сегодня», «просрочено», «тег» и
 * «статус», и как нормализовать сохранённый пресет. Ничего не пишет в файл
 * доски — фильтр влияет только на отображение.
 *
 * Семантика (объявлена явно, чтобы не было сюрпризов):
 *  - today   — дата карточки совпадает с сегодняшней (без даты — не показываем);
 *  - overdue — дата карточки раньше сегодняшней И карточка не завершена и не
 *              отменена (сделанное «вчера» просроченным не считается);
 *  - tag     — в тегах карточки есть выбранный тег (регистр и ведущий `#` не важны);
 *  - status  — статус по чек-символу: open / done / cancelled.
 */

export type CardFilterPreset = 'none' | 'today' | 'overdue' | 'tag' | 'status';
export type CardFilterStatus = 'open' | 'done' | 'cancelled';
export type CardStatusKind = CardFilterStatus;

export interface CardFilterState {
  preset: CardFilterPreset;
  tag?: string;
  status?: CardFilterStatus;
}

export interface CardFilterCard {
  /** Дата карточки в формате YYYY-MM-DD (или null, если даты нет). */
  dateISO?: string | null;
  /** Теги карточки как они пришли из разбора (с `#` или без). */
  tags?: string[];
  status: CardStatusKind;
}

export const EMPTY_CARD_FILTER: CardFilterState = { preset: 'none' };

const PRESETS: CardFilterPreset[] = ['none', 'today', 'overdue', 'tag', 'status'];
const STATUSES: CardFilterStatus[] = ['open', 'done', 'cancelled'];

/** `#Тег` / `тег` / ` ТЕГ ` → `тег`: сравнение тегов без регистра и решётки. */
export const normalizeTag = (tag: string | undefined | null): string =>
  (tag || '').trim().replace(/^#+/, '').toLowerCase();

/**
 * Приводит сохранённое/пришедшее из UI значение к валидному состоянию.
 * Неизвестный пресет → none, невалидный статус → open, тег → нормализованный.
 */
export const normalizeCardFilter = (raw: unknown): CardFilterState => {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_CARD_FILTER };

  const value = raw as Record<string, unknown>;
  const preset = PRESETS.includes(value.preset as CardFilterPreset)
    ? (value.preset as CardFilterPreset)
    : 'none';

  const state: CardFilterState = { preset };
  const status = STATUSES.includes(value.status as CardFilterStatus)
    ? (value.status as CardFilterStatus)
    : undefined;
  const tag = typeof value.tag === 'string' ? normalizeTag(value.tag) : undefined;

  if (preset === 'tag') state.tag = tag || undefined;
  if (preset === 'status') state.status = status || 'open';

  return state;
};

/** Есть ли у фильтра видимый эффект (то есть его надо применять). */
export const isCardFilterActive = (filter: CardFilterState | null | undefined): boolean => {
  if (!filter || filter.preset === 'none') return false;
  if (filter.preset === 'tag') return !!filter.tag;
  if (filter.preset === 'status') return !!filter.status;

  return true;
};

/** Попадает ли карточка под пресет. `todayISO` — сегодняшняя дата в YYYY-MM-DD. */
export const matchesCardFilter = (
  filter: CardFilterState | null | undefined,
  card: CardFilterCard,
  todayISO: string
): boolean => {
  if (!isCardFilterActive(filter)) return true;

  const date = card.dateISO || null;

  switch (filter?.preset) {
    case 'today':
      return date === todayISO;
    case 'overdue':
      return !!date && date < todayISO && card.status === 'open';
    case 'tag': {
      const wanted = normalizeTag(filter.tag);
      if (!wanted) return true;

      return (card.tags || []).some((tag) => normalizeTag(tag) === wanted);
    }
    case 'status':
      return card.status === filter.status;
    default:
      return true;
  }
};

/** Все теги доски в нормализованном виде, по алфавиту — для выпадающего списка. */
export const collectFilterTags = (cards: ReadonlyArray<Pick<CardFilterCard, 'tags'>>): string[] => {
  const tags = new Set<string>();

  cards.forEach((card) => {
    (card.tags || []).forEach((tag) => {
      const normalized = normalizeTag(tag);
      if (normalized) tags.add(normalized);
    });
  });

  return Array.from(tags).sort((a, b) => a.localeCompare(b));
};

/** Подпись активного пресета — для строки состояния и скринридера. */
export const describeCardFilter = (filter: CardFilterState | null | undefined): string => {
  if (!isCardFilterActive(filter)) return '';

  switch (filter?.preset) {
    case 'today':
      return 'today';
    case 'overdue':
      return 'overdue';
    case 'tag':
      return `tag:${normalizeTag(filter.tag)}`;
    case 'status':
      return `status:${filter.status}`;
    default:
      return '';
  }
};
