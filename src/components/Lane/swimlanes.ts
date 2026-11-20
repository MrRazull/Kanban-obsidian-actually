/**
 * W2 поток C: swim lanes — группировка карточек внутри колонки.
 *
 * Чистые функции без DOM/Obsidian — покрыты `tests/w2-view.test.ts`.
 * Группировка только отображательная (D38): ни порядок карточек, ни markdown
 * доски не меняются. Карточки внутри группы идут в исходном порядке.
 */

export type SwimlaneMode = 'none' | 'tag' | 'date' | 'assignee' | 'priority' | 'tag+date';

export const SWIMLANE_MODES: SwimlaneMode[] = [
  'none',
  'tag',
  'date',
  'assignee',
  'priority',
  'tag+date',
];

type GroupLabel = 'No tag' | 'No date' | 'No assignee' | 'No priority' | 'P1 · high' | 'P2 · medium' | 'P3 · low';
type GroupTranslator = (key: GroupLabel) => string;
const defaultGroupLabel: GroupTranslator = key => ({
  'No tag': 'Без тега', 'No date': 'Без даты', 'No assignee': 'Без ответственного',
  'No priority': 'Без приоритета', 'P1 · high': 'P1 · высокий', 'P2 · medium': 'P2 · средний', 'P3 · low': 'P3 · низкий',
}[key]);

export interface SwimlaneCardSource {
  /** Полный текст карточки (уже без внешнего маркера задачи). */
  titleRaw: string;
  /** Теги из метаданных карточки, с `#`. */
  tags?: string[];
  /** Дата карточки в ISO `YYYY-MM-DD`, если есть. */
  dateISO?: string | null;
}

export interface SwimlaneDescriptor {
  key: string;
  label: string;
  order: number;
}

export interface SwimlaneGroup<T> {
  key: string;
  label: string;
  order: number;
  items: T[];
}

export function normalizeSwimlaneMode(value: unknown): SwimlaneMode {
  return typeof value === 'string' && (SWIMLANE_MODES as string[]).includes(value)
    ? (value as SwimlaneMode)
    : 'none';
}

const PRIORITY_TAG = /#p([1-3])\b/i;
const ASSIGNEE_EMOJI = /👤\s*([^\s,;]+)/u;
const ASSIGNEE_FIELD = /(?:^|[\s[])assignee::[ \t]*([^\][\n]+)/i;
const TAG_IN_TEXT = /(?:^|[\s(])#([\p{L}\p{N}_/-]+)/u;

/**
 * Приоритет карточки: `#p1/#p2/#p3` в тексте/тегах или эмодзи tasks
 * (🔺/⏫ → 1, 🔼 → 2, 🔽/⏬ → 3). 0 — приоритета нет.
 */
export function getPriorityLevel(titleRaw: string, tags?: string[]): 0 | 1 | 2 | 3 {
  const fromTags = [...(tags ?? []), titleRaw].join(' ');
  const tagMatch = PRIORITY_TAG.exec(fromTags);

  if (tagMatch) {
    return Number(tagMatch[1]) as 1 | 2 | 3;
  }

  if (titleRaw.includes('🔺') || titleRaw.includes('⏫')) return 1;
  if (titleRaw.includes('🔼')) return 2;
  if (titleRaw.includes('🔽') || titleRaw.includes('⏬')) return 3;

  return 0;
}

export function getPriorityLabel(level: 0 | 1 | 2 | 3, translate: GroupTranslator = defaultGroupLabel): string {
  switch (level) {
    case 1:
      return translate('P1 · high');
    case 2:
      return translate('P2 · medium');
    case 3:
      return translate('P3 · low');
    default:
      return translate('No priority');
  }
}

/** Класс для цвета карточки: `kanban-plugin__item-priority-p1` и т.п. */
export function getPriorityClassName(level: 0 | 1 | 2 | 3): string | null {
  return level === 0 ? null : `item-priority-p${level}`;
}

export function getAssignee(titleRaw: string): string | null {
  const emoji = ASSIGNEE_EMOJI.exec(titleRaw);
  if (emoji) {
    return emoji[1].trim() || null;
  }

  const field = ASSIGNEE_FIELD.exec(titleRaw);
  if (field) {
    return field[1].trim() || null;
  }

  return null;
}

export function getFirstTag(card: SwimlaneCardSource): string | null {
  const fromMeta = (card.tags ?? []).map((tag) => tag.trim()).find((tag) => tag.length > 1);

  if (fromMeta) {
    return fromMeta.startsWith('#') ? fromMeta : `#${fromMeta}`;
  }

  const fromText = TAG_IN_TEXT.exec(card.titleRaw);
  return fromText ? `#${fromText[1]}` : null;
}

const UNDATED_KEY = 'none';
const UNTAGGED_LABEL = 'Без тега';
const NO_DATE_LABEL = 'Без даты';
const NO_ASSIGNEE_LABEL = 'Без ответственного';

export function describeSwimlaneCard(card: SwimlaneCardSource, mode: SwimlaneMode, translate: GroupTranslator = defaultGroupLabel): SwimlaneDescriptor {
  const tag = getFirstTag(card);
  const date = card.dateISO && /^\d{4}-\d{2}-\d{2}$/.test(card.dateISO) ? card.dateISO : null;

  switch (mode) {
    case 'tag':
      return {
        key: tag ? `tag:${tag}` : `tag:${UNDATED_KEY}`,
        label: tag ?? translate('No tag'),
        order: tag ? 0 : 1,
      };
    case 'date':
      return {
        key: `date:${date ?? UNDATED_KEY}`,
        label: date ?? translate('No date'),
        order: date ? 0 : 1,
      };
    case 'assignee': {
      const assignee = getAssignee(card.titleRaw);
      return {
        key: `assignee:${assignee ?? UNDATED_KEY}`,
        label: assignee ?? translate('No assignee'),
        order: assignee ? 0 : 1,
      };
    }
    case 'priority': {
      const level = getPriorityLevel(card.titleRaw, card.tags);
      return {
        key: `priority:p${level}`,
        label: getPriorityLabel(level, translate),
        order: level === 0 ? 4 : level,
      };
    }
    case 'tag+date':
      return {
        key: `tag+date:${tag ?? UNDATED_KEY}|${date ?? UNDATED_KEY}`,
        label: `${tag ?? translate('No tag')} · ${date ?? translate('No date')}`,
        order: (tag ? 0 : 100) + (date ? 0 : 50),
      };
    case 'none':
    default:
      return { key: 'all', label: '', order: 0 };
  }
}

function compareGroups<T>(a: SwimlaneGroup<T>, b: SwimlaneGroup<T>): number {
  if (a.order !== b.order) return a.order - b.order;
  return a.label.localeCompare(b.label, 'ru');
}

/**
 * Группирует карточки для отображения. Возвращает `[]` для режима `none`.
 * Внутри группы сохраняется исходный порядок карточек.
 */
export function groupCardsBySwimlane<T>(
  cards: T[],
  mode: SwimlaneMode,
  getCard: (card: T) => SwimlaneCardSource,
  translate: GroupTranslator = defaultGroupLabel
): SwimlaneGroup<T>[] {
  if (mode === 'none') return [];

  const byKey = new Map<string, SwimlaneGroup<T>>();

  for (const card of cards) {
    const descriptor = describeSwimlaneCard(getCard(card), mode, translate);
    const existing = byKey.get(descriptor.key);

    if (existing) {
      existing.items.push(card);
      continue;
    }

    byKey.set(descriptor.key, {
      key: descriptor.key,
      label: descriptor.label,
      order: descriptor.order,
      items: [card],
    });
  }

  return [...byKey.values()].sort(compareGroups);
}
