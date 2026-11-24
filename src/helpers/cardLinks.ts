/**
 * F1/F2 — ссылки карточки на существующую заметку.
 *
 * Чистый модуль: не импортирует `obsidian`. Ссылка хранится обычным
 * Obsidian-синтаксисом в тексте карточки, поэтому она переносима и не требует
 * новых свойств заметки.
 */

import { removeCardSourceMetadata } from './cardSource';

export interface ParsedCardLink {
  target: string;
  subpath?: string;
  raw: string;
}

const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;

/** Первая внутренняя ссылка карточки (без embed). */
export function findFirstInternalLink(titleRaw: string): ParsedCardLink | null {
  if (!titleRaw) return null;

  titleRaw = removeCardSourceMetadata(titleRaw);

  WIKILINK_RE.lastIndex = 0;

  let match: RegExpExecArray | null;

  while ((match = WIKILINK_RE.exec(titleRaw))) {
    const raw = match[0];
    const indentStart = match.index - 1;
    // `![[...]]` — вложение, а не привязка к заметке.
    if (indentStart >= 0 && titleRaw[indentStart] === '!') continue;

    const full = match[1];
    const hashIndex = full.indexOf('#');
    const target = (hashIndex >= 0 ? full.slice(0, hashIndex) : full).trim();
    const subpath = hashIndex >= 0 ? full.slice(hashIndex + 1).trim() : undefined;

    if (!target) continue;

    return { target, subpath, raw };
  }

  return null;
}

export function normalizeLinkForCompare(link: string): string {
  return link
    .replace(/^!?\[\[/, '')
    .replace(/\]\]$/, '')
    .replace(/\|.*$/, '')
    .replace(/\\/g, '/')
    .replace(/\.md$/i, '')
    .trim()
    .toLowerCase();
}

/** Идемпотентность: такая же цель уже привязана. */
export function cardHasLink(titleRaw: string, target: string): boolean {
  const wanted = normalizeLinkForCompare(target);

  if (!wanted) return false;

  titleRaw = removeCardSourceMetadata(titleRaw || '');

  let match: RegExpExecArray | null;

  WIKILINK_RE.lastIndex = 0;

  while ((match = WIKILINK_RE.exec(titleRaw || ''))) {
    const full = match[1];
    const hashIndex = full.indexOf('#');
    const current = normalizeLinkForCompare(hashIndex >= 0 ? full.slice(0, hashIndex) : full);

    if (current === wanted) return true;
  }

  return false;
}

/**
 * Добавляет ссылку в конец первой строки карточки. Возвращает null, если ссылка
 * уже есть или добавить нечего.
 */
export function appendLinkToCardTitle(titleRaw: string, link: string): string | null {
  const linkTarget = normalizeLinkForCompare(link);

  if (!linkTarget) return null;
  if (cardHasLink(titleRaw, linkTarget)) return null;

  const firstLineBreak = titleRaw.indexOf('\n');
  const firstLine = firstLineBreak >= 0 ? titleRaw.slice(0, firstLineBreak) : titleRaw;
  const rest = firstLineBreak >= 0 ? titleRaw.slice(firstLineBreak) : '';
  const separator = firstLine.endsWith(' ') || firstLine.endsWith('\t') ? '' : ' ';

  return `${firstLine}${separator}${link}${rest}`;
}

/** Экранирование заголовка для `#fragment` внутри wikilink. */
export function escapeHeadingForLink(heading: string): string {
  return (heading || '')
    .replace(/\|/g, '\\|')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/#/g, '\\#')
    .replace(/\r?\n/g, ' ')
    .trim();
}

export function buildHeadingLink(target: string, heading?: string): string {
  const base = (target || '').replace(/^\/+|\/+$/g, '');

  if (!heading) return `[[${base}]]`;

  return `[[${base}#${escapeHeadingForLink(heading)}]]`;
}
