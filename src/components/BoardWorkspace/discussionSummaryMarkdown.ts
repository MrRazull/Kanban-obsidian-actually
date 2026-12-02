import { isEndInsideOpenCodeOrComment } from '../../helpers/noteBlocks';

function containsSummary(markdown: string, summary: string): boolean {
  const lines = `\n${markdown}\n`;
  const block = `\n${summary}\n`;
  for (let start = lines.indexOf(block); start >= 0; start = lines.indexOf(block, start + 1)) {
    const following = lines.slice(start + block.length);
    if (following && !/^[ \t]*\n/.test(following)) continue;
    // A blank line can still belong to a summary when a decision spans several paragraphs.
    const nextLine = following.replace(/^(?:[ \t]*\n)+/, '');
    if (/^(?:[ \t]*-[ \t]|[ \t]{4}\S)/.test(nextLine)) continue;
    if (!isEndInsideOpenCodeOrComment(markdown.slice(0, start))) return true;
  }
  return false;
}

/** Append a complete Markdown block while preserving the original file bytes. */
export function appendDiscussionSummary(markdown: string, summary: string): string {
  const content = summary.trim().replace(/\r\n?/g, '\n');
  if (!content) return markdown;

  const body = markdown.replace(/^\uFEFF/, '');
  const normalized = body.replace(/\r\n?/g, '\n');
  if (containsSummary(normalized, content)) return markdown;

  const separator = !normalized || normalized.endsWith('\n\n') ? '' : normalized.endsWith('\n') ? '\n' : '\n\n';
  const eol = /\r\n|\n|\r/.exec(body)?.[0] ?? '\n';
  return markdown + (separator + content).replace(/\n/g, eol);
}
