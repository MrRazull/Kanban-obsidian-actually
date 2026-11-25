/**
 * F1/F2 link parsing and writes for Kanban cards.
 *
 * Link positions are taken from Markdown's syntax tree so code, embeds, date
 * links, and D92 provenance never become working-note targets.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';

import { genericWrappedExtension, genericWrappedFromMarkdown } from '../parsers/extensions/genericWrapped';
import { findCardSourceMarker } from './cardSource';
import { isResolvableNoteTarget, splitLinkTarget } from './linkTargets';

export interface ParsedCardLink {
  target: string;
  subpath?: string;
  raw: string;
}

export type CardLinkFormat = 'wikilink' | 'markdown' | 'markdown-reference';

export interface CardLinkOccurrence extends ParsedCardLink {
  format: CardLinkFormat;
  alias: string;
  start: number;
  end: number;
  definitionStart?: number;
  definitionEnd?: number;
  definitionRaw?: string;
}

interface LinkDefinition {
  url: string;
  start: number;
  end: number;
  raw: string;
}

type MarkdownNode = {
  type?: unknown;
  value?: unknown;
  url?: unknown;
  identifier?: unknown;
  children?: unknown;
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
};

const DEFAULT_DATE_TRIGGER = '@';

function nodeRange(node: MarkdownNode): { start: number; end: number } | undefined {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  return typeof start === 'number' && typeof end === 'number' && end >= start
    ? { start, end }
    : undefined;
}

function blankPreservingLines(value: string): string {
  return value.replace(/[^\r\n]/g, ' ');
}

function maskComments(value: string): string {
  const chars = value.split('');
  let offset = 0;
  while (offset < value.length) {
    const start = value.indexOf('%%', offset);
    if (start < 0) break;
    const close = value.indexOf('%%', start + 2);
    const end = close < 0 ? value.length : close + 2;
    const masked = blankPreservingLines(value.slice(start, end));
    for (let index = start; index < end; index++) chars[index] = masked[index - start];
    offset = end;
  }
  return chars.join('');
}

/** Preserve offsets while hiding the standalone D92 source field from parsing. */
function maskCardSource(titleRaw: string): string {
  const marker = findCardSourceMarker(titleRaw);
  if (!marker) return titleRaw;
  return titleRaw.slice(0, marker.start) +
    blankPreservingLines(titleRaw.slice(marker.start, marker.end)) +
    titleRaw.slice(marker.end);
}

function targetDetails(rawTarget: string): { target: string; subpath?: string; alias: string } | undefined {
  const parsed = splitLinkTarget(rawTarget);
  if (!parsed || !isResolvableNoteTarget(parsed)) return undefined;
  return {
    target: parsed.path,
    subpath: parsed.blockId ? `^${parsed.blockId}` : parsed.heading || undefined,
    alias: parsed.alias,
  };
}

function collectDefinitions(node: unknown, source: string, definitions: Map<string, LinkDefinition>): void {
  if (!node || typeof node !== 'object') return;
  const current = node as MarkdownNode;
  const range = nodeRange(current);
  if (current.type === 'definition' &&
      typeof current.identifier === 'string' &&
      typeof current.url === 'string' && range) {
    definitions.set(current.identifier.toLowerCase(), {
      url: current.url,
      start: range.start,
      end: range.end,
      raw: source.slice(range.start, range.end),
    });
  }
  if (Array.isArray(current.children)) {
    for (const child of current.children) collectDefinitions(child, source, definitions);
  }
}

function collectLinks(
  node: unknown,
  source: string,
  definitions: Map<string, LinkDefinition>,
  links: CardLinkOccurrence[]
): void {
  if (!node || typeof node !== 'object') return;
  const current = node as MarkdownNode;
  const range = nodeRange(current);

  // These nodes are deliberately not descended into: they are not working-note
  // links, and links inside them must not be used as F2 write targets.
  if (
    current.type === 'code' ||
    current.type === 'inlineCode' ||
    current.type === 'html' ||
    current.type === 'image' ||
    current.type === 'imageReference' ||
    current.type === 'embedWikilink' ||
    current.type === 'dateLink'
  ) return;

  if (current.type === 'wikilink' && typeof current.value === 'string' && range) {
    const details = targetDetails(current.value);
    if (details) {
      links.push({
        ...details,
        raw: source.slice(range.start, range.end),
        format: 'wikilink',
        start: range.start,
        end: range.end,
      });
    }
    return;
  }

  if (current.type === 'link' && typeof current.url === 'string' && range) {
    const details = targetDetails(current.url);
    if (details) {
      links.push({
        ...details,
        raw: source.slice(range.start, range.end),
        format: 'markdown',
        start: range.start,
        end: range.end,
      });
    }
    return;
  }

  if (current.type === 'linkReference' && typeof current.identifier === 'string' && range) {
    const definition = definitions.get(current.identifier.toLowerCase());
    const details = definition && targetDetails(definition.url);
    if (definition && details) {
      links.push({
        ...details,
        raw: source.slice(range.start, range.end),
        format: 'markdown-reference',
        start: range.start,
        end: range.end,
        definitionStart: definition.start,
        definitionEnd: definition.end,
        definitionRaw: definition.raw,
      });
    }
    return;
  }

  if (Array.isArray(current.children)) {
    for (const child of current.children) collectLinks(child, source, definitions, links);
  }
}

/** Ordinary internal wiki and Markdown links in source order. */
export function findCardLinks(titleRaw: string, dateTrigger = DEFAULT_DATE_TRIGGER): CardLinkOccurrence[] {
  if (!titleRaw) return [];
  const source = maskComments(maskCardSource(titleRaw));
  const trigger = dateTrigger || DEFAULT_DATE_TRIGGER;
  const tree = fromMarkdown(source, {
    extensions: [
      genericWrappedExtension('dateLink', `${trigger}[[`, ']]'),
      genericWrappedExtension('embedWikilink', '![[', ']]'),
      genericWrappedExtension('wikilink', '[[', ']]'),
    ],
    mdastExtensions: [
      genericWrappedFromMarkdown('dateLink'),
      genericWrappedFromMarkdown('embedWikilink'),
      genericWrappedFromMarkdown('wikilink'),
    ],
  });
  const definitions = new Map<string, LinkDefinition>();
  const links: CardLinkOccurrence[] = [];
  collectDefinitions(tree, source, definitions);
  collectLinks(tree, source, definitions, links);
  return links.sort((a, b) => a.start - b.start);
}

/** First ordinary internal note link (without its link-format metadata). */
export function findFirstInternalLink(titleRaw: string, dateTrigger = DEFAULT_DATE_TRIGGER): ParsedCardLink | null {
  const link = findCardLinks(titleRaw, dateTrigger)[0];
  return link ? { target: link.target, subpath: link.subpath, raw: link.raw } : null;
}

function rawTargetFromLink(value: string): string {
  const trimmed = (value || '').trim();
  if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) return trimmed.slice(2, -2);

  const markdown = trimmed.match(/^\[[^\]\r\n]*\]\((?:<([^>\r\n]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)$/);
  return markdown ? (markdown[1] ?? markdown[2]).trim() : trimmed;
}

function normalizedPath(rawTarget: string): string {
  const details = splitLinkTarget(rawTarget);
  if (!details) return '';
  return details.path
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\.md$/i, '')
    .trim()
    .toLowerCase();
}

export function normalizeLinkForCompare(link: string): string {
  return normalizedPath(rawTargetFromLink(link));
}

export function cardHasLink(titleRaw: string, target: string, dateTrigger = DEFAULT_DATE_TRIGGER): boolean {
  const wanted = normalizeLinkForCompare(target);
  if (!wanted) return false;
  return findCardLinks(titleRaw, dateTrigger).some((link) => normalizeLinkForCompare(link.target) === wanted);
}

function collectTaskDecorationRanges(node: unknown, ranges: Array<{ start: number; end: number }>): void {
  if (!node || typeof node !== 'object') return;
  const current = node as MarkdownNode;
  const range = nodeRange(current);
  if (
    range && (
      current.type === 'code' ||
      current.type === 'inlineCode' ||
      current.type === 'html' ||
      current.type === 'image' ||
      current.type === 'imageReference' ||
      current.type === 'link' ||
      current.type === 'linkReference' ||
      current.type === 'definition' ||
      current.type === 'wikilink' ||
      current.type === 'embedWikilink' ||
      current.type === 'dateLink'
    )
  ) {
    ranges.push(range);
    return;
  }
  if (Array.isArray(current.children)) {
    for (const child of current.children) collectTaskDecorationRanges(child, ranges);
  }
}

function protectedRangeAt(offset: number, ranges: Array<{ start: number; end: number }>): { start: number; end: number } | undefined {
  return ranges.find((range) => range.start <= offset && offset < range.end);
}

function maskTaskComments(
  source: string,
  protectedRanges: Array<{ start: number; end: number }>
): { text: string; unclosedStart?: number } {
  const chars = source.split('');
  let offset = 0;
  let unclosedStart: number | undefined;
  while (offset < source.length) {
    const start = source.indexOf('%%', offset);
    if (start < 0) break;
    const protectedStart = protectedRangeAt(start, protectedRanges);
    if (protectedStart) {
      offset = protectedStart.end;
      continue;
    }

    let close = -1;
    let closeSearch = start + 2;
    while (closeSearch < source.length) {
      const candidate = source.indexOf('%%', closeSearch);
      if (candidate < 0) break;
      const protectedClose = protectedRangeAt(candidate, protectedRanges);
      if (protectedClose) {
        closeSearch = protectedClose.end;
        continue;
      }
      close = candidate;
      break;
    }
    const end = close < 0 ? source.length : close + 2;
    for (let index = start; index < end; index++) {
      if (source[index] !== '\r' && source[index] !== '\n') chars[index] = ' ';
    }
    if (close < 0) unclosedStart = start;
    offset = end;
  }
  return { text: chars.join(''), unclosedStart };
}

function maskTaskDecorations(firstLine: string, dateTrigger: string): { text: string; unclosedCommentStart?: number } {
  const source = maskCardSource(firstLine);
  const trigger = dateTrigger || DEFAULT_DATE_TRIGGER;
  const tree = fromMarkdown(source, {
    extensions: [
      genericWrappedExtension('dateLink', `${trigger}[[`, ']]'),
      genericWrappedExtension('embedWikilink', '![[', ']]'),
      genericWrappedExtension('wikilink', '[[', ']]'),
    ],
    mdastExtensions: [
      genericWrappedFromMarkdown('dateLink'),
      genericWrappedFromMarkdown('embedWikilink'),
      genericWrappedFromMarkdown('wikilink'),
    ],
  });
  const ranges: Array<{ start: number; end: number }> = [];
  collectTaskDecorationRanges(tree, ranges);
  const comments = maskTaskComments(source, ranges);
  const masked = comments.text.split('');
  for (const range of ranges) {
    for (let index = range.start; index < range.end; index++) masked[index] = ' ';
  }
  return { text: masked.join(''), unclosedCommentStart: comments.unclosedStart };
}

function taskTailStart(firstLine: string, dateTrigger: string): number {
  const masked = maskTaskDecorations(firstLine, dateTrigger);
  const text = masked.text;
  const marker = /(?:^|\s)(?:#[\p{L}\p{N}_/-]+|\^[\p{L}\p{N}_-]+|🛫|➕|📅|📆|🗓|✅|❌|⏳|⌛|🔁|⛔️?|🆔|🔺|⏫|🔼|🔽|⏬)/gu;
  let match: RegExpExecArray | null;
  let earliest = firstLine.length;
  while ((match = marker.exec(text))) {
    const markerIndex = match.index + (match[0].startsWith(' ') ? 1 : 0);
    earliest = Math.min(earliest, markerIndex);
  }
  if (masked.unclosedCommentStart !== undefined) {
    earliest = Math.min(earliest, masked.unclosedCommentStart);
  }
  while (earliest > 0 && /[ \t]/.test(firstLine[earliest - 1])) earliest--;
  return earliest;
}

/**
 * Adds a link after the visible task title and before trailing Tasks fields,
 * tags, and a block ID. Returns null for an equivalent existing link/no-op.
 */
export function appendLinkToCardTitle(titleRaw: string, link: string, dateTrigger = DEFAULT_DATE_TRIGGER): string | null {
  const linkTarget = normalizeLinkForCompare(link);
  if (!linkTarget || cardHasLink(titleRaw, linkTarget, dateTrigger)) return null;

  const lineBreak = /\r\n|\n|\r/.exec(titleRaw);
  const firstLine = lineBreak ? titleRaw.slice(0, lineBreak.index) : titleRaw;
  const rest = lineBreak ? titleRaw.slice(lineBreak.index) : '';
  const insertAt = taskTailStart(firstLine, dateTrigger);
  const prefix = firstLine.slice(0, insertAt);
  const suffix = firstLine.slice(insertAt);
  const insertion = prefix.length > 0
    ? ` ${link}`
    : `${link}${suffix.length > 0 ? ' ' : ''}`;
  const nextFirstLine = `${prefix}${insertion}${suffix}`;
  return `${nextFirstLine}${rest}`;
}

function splitAlias(linkText: string): { target: string; alias: string } {
  let escapeCount = 0;
  for (let index = 0; index < linkText.length; index++) {
    if (linkText[index] === '\\') {
      escapeCount++;
      continue;
    }
    if (linkText[index] === '|' && escapeCount % 2 === 0) {
      return { target: linkText.slice(0, index), alias: linkText.slice(index) };
    }
    escapeCount = 0;
  }
  return { target: linkText, alias: '' };
}

function linkTargetWithHeading(target: string, heading: string, includeMarkdownExtension: boolean): string {
  const path = target.replace(/\.md$/i, '');
  const extension = includeMarkdownExtension && /\.md$/i.test(target) ? '.md' : '';
  return `${path}${extension}#${escapeHeadingForLink(heading)}`;
}

function markdownTargetWithHeading(target: string, heading: string, includeMarkdownExtension: boolean): string {
  const path = target.replace(/\.md$/i, '');
  const extension = includeMarkdownExtension && /\.md$/i.test(target) ? '.md' : '';
  const encodedPath = encodeURI(`${path}${extension}`).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return `${encodedPath}#${encodeURIComponent(heading)}`;
}

function replaceReferenceDefinition(raw: string, target: string, heading: string): string | null {
  const match = /^(\s*\[[^\]\r\n]+\]:\s*)(<[^>\r\n]+>|[^\s]+)(.*)$/.exec(raw);
  if (!match) return null;
  const originalTarget = match[2].startsWith('<') && match[2].endsWith('>')
    ? match[2].slice(1, -1)
    : match[2];
  const details = splitLinkTarget(originalTarget);
  if (!details) return null;
  const nextTarget = markdownTargetWithHeading(target, heading, /\.md(?:#|$)/i.test(originalTarget));
  return `${match[1]}${match[2].startsWith('<') ? `<${nextTarget}>` : nextTarget}${match[3]}`;
}

/** Rebuild one selected link with a new heading while retaining its syntax and alias. */
export function buildHeadingLinkForOccurrence(link: CardLinkOccurrence, targetPath: string, heading: string): string | null {
  if (link.format === 'wikilink') {
    const inner = link.raw.slice(2, -2);
    const { alias } = splitAlias(inner);
    const includeExtension = /\.md(?:#|$)/i.test(inner.split('|', 1)[0]);
    return `[[${linkTargetWithHeading(targetPath, heading, includeExtension)}${alias}]]`;
  }

  if (link.format === 'markdown') {
    const match = /^(\[([^\]]*)\]\()(<[^>]+>|[^\s)]+)(\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?(\))$/.exec(link.raw);
    if (!match) return null;
    const originalTarget = match[3].startsWith('<') && match[3].endsWith('>')
      ? match[3].slice(1, -1)
      : match[3];
    const includeExtension = /\.md(?:#|$)/i.test(originalTarget);
    const nextTarget = markdownTargetWithHeading(targetPath, heading, includeExtension);
    const markdownTarget = match[3].startsWith('<')
      ? `<${nextTarget}>`
      : nextTarget;
    return `${match[1]}${markdownTarget}${match[4] || ''}${match[5]}`;
  }

  if (link.format === 'markdown-reference' && link.definitionRaw) {
    return replaceReferenceDefinition(link.definitionRaw, targetPath.replace(/#.*$/, ''), heading);
  }

  return null;
}

/** Replace the exact selected occurrence, preserving the separate D92 source line. */
export function replaceCardLinkOccurrence(
  titleRaw: string,
  link: CardLinkOccurrence,
  replacement: string
): string | null {
  if (link.format === 'markdown-reference') {
    if (typeof link.definitionStart !== 'number' || typeof link.definitionEnd !== 'number' || !link.definitionRaw) return null;
    return titleRaw.slice(0, link.definitionStart) + replacement + titleRaw.slice(link.definitionEnd);
  }
  if (link.start < 0 || link.end > titleRaw.length || titleRaw.slice(link.start, link.end) !== link.raw) return null;
  return titleRaw.slice(0, link.start) + replacement + titleRaw.slice(link.end);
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
