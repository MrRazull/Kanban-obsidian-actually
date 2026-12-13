import { Stat } from 'obsidian';
import { Item } from 'src/components/types';

export interface FileAccessor {
  isEmbed: boolean;
  target: string;
  stats?: Stat;
}

export function markRangeForDeletion(str: string, range: { start: number; end: number }): string {
  const len = str.length;

  let start = range.start;
  while (start > 0 && str[start - 1] === ' ') start--;

  let end = range.end;
  while (end < len - 1 && str[end + 1] === ' ') end++;

  return str.slice(0, start) + '\u0000'.repeat(end - start) + str.slice(end);
}

export function executeDeletion(str: string) {
  return str.replace(/ *\0+ */g, ' ').trim();
}

export function replaceNewLines(str: string) {
  return str.trim().replace(/(?:\r\n|\n)/g, '<br>');
}

export function replaceBrs(str: string) {
  return str.replace(/<br>/g, '\n').trim();
}

export function indentNewLines(str: string) {
  const useTab = (app.vault as any).getConfig('useTab');
  return str.trim().replace(/(?:\r\n|\n)/g, useTab ? '\n\t' : '\n    ');
}

const captureBlockIdPattern = /^kc-[a-z0-9]{10}$/;
const captureBlockSuffixPattern = /\r?\n[ \t]*\r?\n(?: {4}|\t)\^(kc-[a-z0-9]{10})[ \t]*$/;

export function findCaptureBlockSuffix(raw: string): { start: number; blockId: string } | undefined {
  if (!raw.includes('\n')) return undefined;
  const suffix = captureBlockSuffixPattern.exec(raw);
  return suffix ? { start: suffix.index, blockId: suffix[1] } : undefined;
}

export function insertCardBlockId(markdown: string, blockId: string | undefined, newline: string, indent: string): string {
  if (!blockId) return markdown;
  if (captureBlockIdPattern.test(blockId)) return markdown + newline + newline + indent + '^' + blockId;
  const firstEnd = markdown.indexOf(newline);
  const end = firstEnd < 0 ? markdown.length : firstEnd;
  return markdown.slice(0, end) + ' ^' + blockId + markdown.slice(end);
}

export function addBlockId(str: string, item: Item) {
  if (!item.data.blockId) return str;
  const indent = captureBlockIdPattern.test(item.data.blockId) && (app.vault as any).getConfig('useTab') ? '\t' : '    ';
  return insertCardBlockId(str, item.data.blockId, '\n', indent);
}

export function removeBlockId(str: string) {
  if (!str.includes('\n')) return str.includes('^') ? str.replace(/\s+\^([a-zA-Z0-9-]+)$/, '') : str;
  const lines = str.split(/(?:\r\n|\n)/g);

  lines[0] = lines[0].replace(/\s+\^([a-zA-Z0-9-]+)$/, '');

  return lines.join('\n');
}

export function dedentNewLines(str: string) {
  return str.trim().replace(/(?:\r\n|\n)(?: {4}|\t)/g, '\n');
}

export function parseLaneTitle(str: string) {
  str = replaceBrs(str);

  const match = str.match(/^(.*?)\s*\((\d+)\)$/);
  if (match == null) return { title: str, maxItems: 0 };

  return { title: match[1], maxItems: Number(match[2]) };
}
