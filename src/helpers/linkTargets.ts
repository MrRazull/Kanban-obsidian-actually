/**
 * K04: разбор цели внутренней ссылки на заметку.
 *
 * Раньше обработчик принимал только строку, оканчивающуюся на `.md`, поэтому
 * `[[Заметка.md#Раздел]]` и `[[Заметка.md^блок]]` вообще не получали
 * fileAccessor (карточка выглядела как обычный текст), а `decodeURIComponent`
 * на битом percent-encoding бросал исключение и ронял разбор всей доски.
 *
 * Здесь разбор отделён от Obsidian, чтобы его проверяли unit-тесты.
 */

export interface LinkTarget {
  /** Исходная цель как она записана в ссылке (без изменений). */
  raw: string;
  /** Путь к файлу без fragment/alias, percent-decoding выполнен безопасно. */
  path: string;
  /** Заголовок после `#` (пустая строка, если его нет). */
  heading: string;
  /** Markdown block-id после `^` (пустая строка, если его нет). */
  blockId: string;
  /** Текст после `|`. */
  alias: string;
  /** Цель выглядит как markdown-заметка (расширение `.md`). */
  isMarkdown: boolean;
}

const hasScheme = (value: string) => /^[a-z][a-z0-9+.-]*:/i.test(value);

/** Безопасный percent-decode: битая последовательность остаётся как есть. */
export const safeDecodePath = (value: string): string => {
  if (!value.includes('%')) {
    return value;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * Разбирает цель ссылки на путь/заголовок/block-id/alias.
 * Возвращает null для внешних ссылок и пустых целей.
 */
export const splitLinkTarget = (url: string | undefined | null): LinkTarget | null => {
  const raw = (url || '').trim();

  if (!raw || hasScheme(raw) || raw.startsWith('//')) {
    return null;
  }

  const pipeIndex = raw.indexOf('|');
  const withoutAlias = pipeIndex === -1 ? raw : raw.slice(0, pipeIndex);
  const alias = pipeIndex === -1 ? '' : raw.slice(pipeIndex + 1);

  const hashIndex = withoutAlias.indexOf('#');
  let pathPart = hashIndex === -1 ? withoutAlias : withoutAlias.slice(0, hashIndex);
  let heading = hashIndex === -1 ? '' : withoutAlias.slice(hashIndex + 1);

  // `[[Заметка.md^block-id]]` — block-ref вне заголовка.
  const caretIndex = pathPart.indexOf('^');

  let blockId = '';

  if (caretIndex !== -1) {
    blockId = pathPart.slice(caretIndex + 1);
    pathPart = pathPart.slice(0, caretIndex);
  }

  // `[[Заметка.md#^block-id]]` — block-ref внутри fragment.
  if (!blockId && heading.startsWith('^')) {
    blockId = heading.slice(1);
    heading = '';
  }

  const path = safeDecodePath(pathPart).trim();

  if (!path) {
    return null;
  }

  return {
    raw,
    path,
    heading,
    blockId,
    alias,
    isMarkdown: /\.md$/i.test(path),
  };
};

/**
 * Цель, которую имеет смысл передать в `metadataCache.getFirstLinkpathDest`:
 * markdown-заметка либо заметка без расширения (Obsidian разрешает и так).
 * Внешние ссылки и embed'ы картинок сюда не попадают.
 */
export const isResolvableNoteTarget = (target: LinkTarget | null): boolean => {
  if (!target) {
    return false;
  }

  if (target.isMarkdown) {
    return true;
  }

  // Путь без расширения — Obsidian сам подставит `.md`.
  return !/\.[a-z0-9]{1,8}$/i.test(target.path);
};
