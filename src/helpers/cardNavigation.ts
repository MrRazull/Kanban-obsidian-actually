/**
 * B6.5 шаг 4b: навигация стрелками ↑/↓ внутри колонки между карточками.
 *
 * Здесь только чистая логика, чтобы её можно было проверить без DOM:
 *  - какую клавишу считать навигацией по списку карточек;
 *  - когда её нельзя перехватывать (IME/составной ввод, редактирование текста,
 *    модификаторы) — иначе стрелки перестанут работать в редакторе карточки и
 *    в полях ввода;
 *  - индекс следующей карточки в пределах списка (без перескока через границу).
 *
 * DOM-часть (собственно перевод фокуса) живёт в `Item.tsx`: она находит
 * ближайший `[role="list"]`, берёт его `[role="listitem"]` и фокусирует соседа.
 */

export type CardArrowDirection = 'next' | 'prev';

/** Поля события клавиатуры, которые нужны решению. Подмножество KeyboardEvent. */
export interface CardArrowKeyLike {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  /** Имя тега цели события (`event.target.tagName`), если есть. */
  targetTagName?: string;
  /** Явный признак редактируемого поля, если известен. */
  targetIsEditable?: boolean;
}

/** Теги, внутри которых стрелки — часть работы с текстом, а не навигации по списку. */
const TEXT_ENTRY_TAGS = ['INPUT', 'TEXTAREA', 'SELECT', 'OPTION'];

/**
 * Клавиша → направление движения по списку.
 * Обрабатываем только ↑/↓: ←/→ оставлены браузеру и прокрутке доски.
 */
export const getCardArrowDirection = (key: string | undefined | null): CardArrowDirection | null => {
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'prev';
  return null;
};

/** Находится ли цель события в поле ввода/редакторе (включая contenteditable). */
export const isTextEntryTarget = (eventLike: CardArrowKeyLike): boolean => {
  if (eventLike.targetIsEditable) return true;

  const tagName = (eventLike.targetTagName || '').toUpperCase();
  return TEXT_ENTRY_TAGS.includes(tagName);
};

/**
 * Решение по событию: направление навигации или `null`, если событие не наше.
 *
 * Не перехватываем:
 *  - составной ввод и IME (`isComposing`, legacy `keyCode === 229`) — иначе
 *    китайский/японский/корейский ввод ломается на выборе иероглифа;
 *  - поля ввода, textarea, contenteditable (MarkdownEditor карточки) — стрелки
 *    там двигают каретку;
 *  - сочетания с модификаторами (Alt/Ctrl/Cmd/Shift) — это выделение и хоткеи.
 */
export const shouldHandleCardArrow = (
  eventLike: CardArrowKeyLike
): CardArrowDirection | null => {
  if (eventLike.isComposing) return null;
  if (eventLike.keyCode === 229) return null;

  if (eventLike.altKey || eventLike.ctrlKey || eventLike.metaKey || eventLike.shiftKey) {
    return null;
  }

  if (isTextEntryTarget(eventLike)) return null;

  return getCardArrowDirection(eventLike.key);
};

/**
 * Индекс соседней карточки в пределах списка.
 *
 * Возвращает `null` на границе (первая карточка вверх, последняя вниз): фокус не
 * перескакивает в соседнюю колонку и не «заворачивается» по кругу.
 */
export const getAdjacentCardIndex = (
  currentIndex: number,
  direction: CardArrowDirection,
  count: number
): number | null => {
  if (!Number.isInteger(currentIndex) || !Number.isInteger(count)) return null;
  if (currentIndex < 0 || currentIndex >= count) return null;

  const next = direction === 'next' ? currentIndex + 1 : currentIndex - 1;

  return next < 0 || next >= count ? null : next;
};