import { splitLinkTarget } from './linkTargets';

/**
 * Persistent origin metadata for cards created from notes.
 *
 * The wikilink deliberately stays in Markdown (inside an inline field) so
 * Obsidian can index it and update it when the linked note is renamed. The
 * list parser hides this field from the rendered card title.
 */

const SOURCE_KEY = 'kanban-source';

export interface CardSourceMarker {
  /** Canonical Obsidian linktext, without `[[ ]]` or an alias. */
  linktext: string;
  /** Offset of the complete marker line, including its leading indentation. */
  start: number;
  /** Offset just after the marker line content, before its line ending. */
  end: number;
}

function findUnescapedClosing(value: string, start: number): number {
  for (let index = start; index < value.length - 1; index++) {
    if (value[index] !== ']' || value[index + 1] !== ']') continue;

    let escapes = 0;
    for (let previous = index - 1; previous >= 0 && value[previous] === '\\'; previous--) {
      escapes++;
    }

    if (escapes % 2 === 0) return index;
  }

  return -1;
}

function stripAlias(linktext: string): string {
  for (let index = 0; index < linktext.length; index++) {
    if (linktext[index] !== '|') continue;

    let escapes = 0;
    for (let previous = index - 1; previous >= 0 && linktext[previous] === '\\'; previous--) {
      escapes++;
    }

    if (escapes % 2 === 0) return linktext.slice(0, index);
  }

  return linktext;
}

export function parseCardSourceLink(link: string): string | undefined {
  let value = (link || '').trim();
  if (!value || value.startsWith('!')) return undefined;

  const markdownLink = value.match(/^\[[^\]\r\n]*\]\((?:<([^>\r\n]+)>|([^\r\n]+))\)$/);
  if (markdownLink) value = (markdownLink[1] ?? markdownLink[2]).trim();

  if (value.startsWith('[[') && value.endsWith(']]')) {
    value = value.slice(2, -2);
  }

  value = stripAlias(value).trim();
  if (
    !value ||
    /[\r\n]/.test(value) ||
    value.includes('[') ||
    value.includes(']')
  ) return undefined;

  const target = splitLinkTarget(value);
  if (!target) return undefined;

  const fragment = target.blockId
    ? `#^${target.blockId}`
    : target.heading
      ? `#${target.heading}`
      : '';
  return `${target.path}${fragment}`;
}

function parseMarkerLine(line: string): string | undefined {
  const prefix = `[${SOURCE_KEY}::`;
  if (!line.startsWith(prefix) || !line.endsWith(']')) return undefined;

  const value = line.slice(prefix.length, -1).trim();
  if (!value.startsWith('[[')) return undefined;

  const closing = findUnescapedClosing(value, 2);
  if (closing < 0 || value.slice(closing + 2).trim()) return undefined;

  const linktext = parseCardSourceLink(value.slice(2, closing));
  if (
    !linktext ||
    /[\r\n]/.test(linktext) ||
    linktext.includes('[') ||
    linktext.includes(']')
  ) return undefined;

  return linktext;
}

interface LineState {
  offset: number;
  content: string;
  endingLength: number;
}

function* linesOf(markdown: string): Generator<LineState> {
  let offset = 0;

  while (offset < markdown.length) {
    const lineFeed = markdown.indexOf('\n', offset);
    const end = lineFeed < 0 ? markdown.length : lineFeed;
    const hasCarriageReturn = end > offset && markdown[end - 1] === '\r';
    const contentEnd = hasCarriageReturn ? end - 1 : end;

    yield {
      offset,
      content: markdown.slice(offset, contentEnd),
      endingLength: lineFeed < 0 ? 0 : hasCarriageReturn ? 2 : 1,
    };

    offset = lineFeed < 0 ? markdown.length : lineFeed + 1;
  }

  if (markdown.length === 0 || /(?:\r\n|\n)$/.test(markdown)) {
    yield { offset: markdown.length, content: '', endingLength: 0 };
  }
}

function getContinuationContent(line: string, allowListIndent: boolean): string | undefined {
  if (!allowListIndent) return line.startsWith(' ') || line.startsWith('\t') ? undefined : line;

  if (line.startsWith('    ')) return line.slice(4);
  if (line.startsWith('\t')) return line.slice(1);
  if (line.startsWith(' ') || line.startsWith('\t')) return undefined;
  return line;
}

/**
 * Finds the reserved standalone source field. `allowListIndent` is for the
 * parser's original list-item source, where one continuation indent remains;
 * normal card `titleRaw` has already been dedented and uses the default.
 */
export function findCardSourceMarker(
  markdown: string,
  allowListIndent: boolean = false
): CardSourceMarker | undefined {
  if (!markdown.includes(`[${SOURCE_KEY}::`)) return undefined;

  let fence: { char: '`' | '~'; length: number } | undefined;
  let inHtmlComment = false;
  let inObsidianComment = false;

  for (const line of linesOf(markdown)) {
    const normalized = getContinuationContent(line.content, allowListIndent);
    const text = normalized ?? '';

    if (fence) {
      const fenceClose = new RegExp(`^ {0,3}${fence.char === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
      if (fenceClose.test(text)) fence = undefined;
      continue;
    }

    if (inHtmlComment) {
      if (text.includes('-->')) inHtmlComment = false;
      continue;
    }

    if (inObsidianComment) {
      if (text.includes('%%')) inObsidianComment = false;
      continue;
    }

    const fenceOpen = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceOpen && (fenceOpen[1][0] !== '`' || !fenceOpen[2].includes('`'))) {
      fence = { char: fenceOpen[1][0] as '`' | '~', length: fenceOpen[1].length };
      continue;
    }

    const commentStart = text.indexOf('<!--');
    if (commentStart >= 0 && text.indexOf('-->', commentStart + 4) < 0) {
      inHtmlComment = true;
      continue;
    }

    const obsidianCommentStart = text.indexOf('%%');
    if (obsidianCommentStart >= 0 && text.indexOf('%%', obsidianCommentStart + 2) < 0) {
      inObsidianComment = true;
      continue;
    }

    // A marker embedded in a block quote, list item, inline code, or prose is
    // content. The reserved form is exactly one standalone continuation line.
    const linktext = parseMarkerLine(text);
    if (linktext !== undefined) {
      return { linktext, start: line.offset, end: line.offset + line.content.length };
    }
  }

  return undefined;
}

function findSafeInsertionOffset(markdown: string): number | undefined {
  let fence: { char: '`' | '~'; length: number } | undefined;
  let inHtmlComment = false;
  let inObsidianComment = false;

  for (const line of linesOf(markdown)) {
    const text = line.content;

    if (fence) {
      const fenceClose = new RegExp(`^ {0,3}${fence.char === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
      if (fenceClose.test(text)) fence = undefined;
    } else if (inHtmlComment) {
      if (text.includes('-->')) inHtmlComment = false;
    } else if (inObsidianComment) {
      if (text.includes('%%')) inObsidianComment = false;
    } else {
      const fenceOpen = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (fenceOpen && (fenceOpen[1][0] !== '`' || !fenceOpen[2].includes('`'))) {
        fence = { char: fenceOpen[1][0] as '`' | '~', length: fenceOpen[1].length };
      } else {
        const commentStart = text.indexOf('<!--');
        if (commentStart >= 0 && text.indexOf('-->', commentStart + 4) < 0) {
          inHtmlComment = true;
        } else {
          const obsidianCommentStart = text.indexOf('%%');
          if (obsidianCommentStart >= 0 && text.indexOf('%%', obsidianCommentStart + 2) < 0) {
            inObsidianComment = true;
          }
        }
      }
    }

    const isFirstLine = line.offset === 0;
    const isOutsideProtectedContext = !fence && !inHtmlComment && !inObsidianComment;
    if (isFirstLine && isOutsideProtectedContext) {
      return line.offset + line.content.length + line.endingLength;
    }
    if (!isFirstLine && isOutsideProtectedContext) {
      return line.offset + line.content.length + line.endingLength;
    }
  }

  return undefined;
}

/** Returns an origin linktext such as `Notes/A#^block-id`, if present. */
export function getCardSource(raw: string): string | undefined {
  return findCardSourceMarker(raw)?.linktext;
}

/** Removes only a recognized standalone source marker from display text. */
export function removeCardSourceMetadata(raw: string): string {
  const marker = findCardSourceMarker(raw);
  if (!marker) return raw;

  let start = marker.start;
  let end = marker.end;
  const hasLineEnding = raw.startsWith('\r\n', end) || raw.startsWith('\n', end);

  if (hasLineEnding) {
    end += raw.startsWith('\r\n', end) ? 2 : 1;
  } else if (start >= 2 && raw.slice(start - 2, start) === '\r\n') {
    start -= 2;
  } else if (start > 0 && raw[start - 1] === '\n') {
    start -= 1;
  }

  return raw.slice(0, start) + raw.slice(end);
}

/** Adds or replaces a standalone provenance field after the first title line. */
export function appendCardSource(title: string, link: string): string {
  const linktext = parseCardSourceLink(link);
  if (!linktext) return title;

  const current = findCardSourceMarker(title);
  if (current?.linktext === linktext) return title;

  const content = current ? removeCardSourceMetadata(title) : title;
  const lineEndingMatch = content.match(/\r\n|\n/);
  const lineEnding = lineEndingMatch?.[0] ?? '\n';
  const marker = `[${SOURCE_KEY}:: [[${linktext}]]]`;

  if (!content) return marker;

  const insertAt = findSafeInsertionOffset(content);
  if (insertAt === undefined) return title;

  const prefix = insertAt > 0 && content[insertAt - 1] !== '\n' ? lineEnding : '';
  const suffix = insertAt < content.length || /(?:\r\n|\n)$/.test(content) ? lineEnding : '';
  return `${content.slice(0, insertAt)}${prefix}${marker}${suffix}${content.slice(insertAt)}`;
}

/** Appends text to the card body without attaching it to the source marker. */
export function appendCardTextBeforeSource(raw: string, suffix: string): string {
  const source = getCardSource(raw);
  if (!source) return raw + suffix;
  const content = removeCardSourceMetadata(raw);
  const updated = appendCardSource(content + suffix, source);
  if (getCardSource(updated) === source) return updated;
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const separateLine = appendCardSource(content + newline + suffix.trimStart(), source);
  return getCardSource(separateLine) === source ? separateLine : raw;
}
