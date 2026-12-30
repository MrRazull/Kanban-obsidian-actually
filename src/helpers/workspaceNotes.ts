import { App, MarkdownView, parseYaml, TFile } from 'obsidian';

import { defaultDateTrigger } from '../settingHelpers';
import { findCardLinks } from './cardLinks';

const KANBAN_FRONTMATTER_KEY = 'kanban-plugin';

export interface WorkspaceNoteSnapshot {
  file: TFile;
  path: string;
  /** Exact raw Vault.read() result, including any leading BOM and original EOLs. */
  markdown: string;
}

export class WorkspaceNoteError extends Error {
  readonly code: 'unavailable' | 'conflict' | 'native-editor';

  constructor(code: WorkspaceNoteError['code'], message: string) {
    super(message);
    this.name = 'WorkspaceNoteError';
    this.code = code;
  }
}

function stripLeadingBom(markdown: string): string {
  return markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown;
}

/** Textarea value: no BOM and LF-only line endings. */
export function workspaceNoteText(markdown: string): string {
  return stripLeadingBom(markdown).replace(/\r\n?/g, '\n');
}

/** Detects a Kanban marker in a note's YAML frontmatter, even before cache refresh. */
export function hasKanbanFrontmatter(markdown: string): boolean {
  const content = stripLeadingBom(markdown);
  const opening = /^---[ \t]*(?:\r\n|\n|\r)/.exec(content);
  if (!opening) return false;

  const lines = content.slice(opening[0].length).split(/\r\n|\n|\r/);
  const end = lines.findIndex((line) => /^(?:---|\.\.\.)[ \t]*(?:#.*)?$/.test(line));
  const header = end < 0 ? lines : lines.slice(0, end);
  if (end >= 0) {
    try {
      const parsed = parseYaml(header.join('\n'));
      return !!parsed && Object.prototype.hasOwnProperty.call(parsed, KANBAN_FRONTMATTER_KEY);
    } catch {
      // Still recognize an explicit board marker in malformed frontmatter.
    }
  }
  return header.some((line) => /^[ \t]*(?:kanban-plugin|"kanban-plugin"|'kanban-plugin')[ \t]*:/.test(line));
}

function isKanbanBoard(app: App, file: TFile, markdown?: string): boolean {
  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
  const hasCachedMarker = !!frontmatter && Object.prototype.hasOwnProperty.call(
    frontmatter,
    KANBAN_FRONTMATTER_KEY
  );

  return hasCachedMarker || (markdown !== undefined && hasKanbanFrontmatter(markdown));
}

function isMarkdownFile(file: TFile): boolean {
  return file.extension.toLowerCase() === 'md';
}

/**
 * Resolve ordinary vault note links from a card in source order. Provenance,
 * date links, embeds, code, external URLs, missing files, and boards are omitted.
 */
export function getWorkspaceNoteFiles(
  app: App,
  board: TFile,
  titleRaw: string,
  dateTrigger?: string
): TFile[] {
  if (!titleRaw) return [];

  const files: TFile[] = [];
  const seenPaths = new Set<string>();

  for (const link of findCardLinks(titleRaw, dateTrigger || defaultDateTrigger)) {

    let file: TFile | null = null;
    try {
      file = app.metadataCache.getFirstLinkpathDest(link.target, board.path);
    } catch {
      continue;
    }

    if (
      !(file instanceof TFile) ||
      !isMarkdownFile(file) ||
      file === board ||
      file.path === board.path ||
      isKanbanBoard(app, file)
    ) continue;

    if (seenPaths.has(file.path)) continue;
    seenPaths.add(file.path);
    files.push(file);
  }

  return files;
}

function assertFileIdentity(app: App, file: TFile, path: string): void {
  if (file.path !== path) {
    throw new WorkspaceNoteError('conflict', 'The note was moved or renamed. Reload it before saving.');
  }

  if (app.vault.getAbstractFileByPath(path) !== file) {
    throw new WorkspaceNoteError('unavailable', 'The note is no longer available in this vault.');
  }
}

function assertEditableNote(app: App, file: TFile, markdown?: string): void {
  if (!isMarkdownFile(file) || isKanbanBoard(app, file, markdown)) {
    throw new WorkspaceNoteError('unavailable', 'Kanban boards and non-Markdown files cannot be edited here.');
  }
}

export async function readWorkspaceNote(app: App, file: TFile): Promise<WorkspaceNoteSnapshot> {
  const path = file.path;
  assertFileIdentity(app, file, path);
  assertEditableNote(app, file);

  const markdown = await app.vault.read(file);

  assertFileIdentity(app, file, path);
  assertEditableNote(app, file, markdown);
  return { file, path, markdown };
}

function lineEndingOf(markdown: string): string {
  return /\r\n|\n|\r/.exec(stripLeadingBom(markdown))?.[0] || '\n';
}

function serializeDraft(snapshotMarkdown: string, draft: string): string {
  const normalizedDraft = workspaceNoteText(draft);
  const bom = snapshotMarkdown.charCodeAt(0) === 0xfeff ? '\uFEFF' : '';
  const lineEnding = lineEndingOf(snapshotMarkdown);
  return bom + normalizedDraft.replace(/\n/g, lineEnding);
}

export function assertNativeMarkdownViewsMatch(
  app: App,
  file: TFile,
  path: string,
  markdown: string
): void {
  const expected = workspaceNoteText(markdown);
  let hasConflict = false;

  app.workspace.iterateAllLeaves((leaf) => {
    const view = leaf.view;
    if (!(view instanceof MarkdownView) || view.getMode() !== 'source' || view.file?.path !== path) return;

    if (view.file !== file) {
      hasConflict = true;
      return;
    }

    try {
      if (workspaceNoteText(view.editor.getValue()) !== expected) hasConflict = true;
    } catch {
      hasConflict = true;
    }
  });

  if (hasConflict) {
    throw new WorkspaceNoteError(
      'native-editor',
      'The note has unsaved changes in an Obsidian editor. Save or reload it before continuing.'
    );
  }
}

export async function saveWorkspaceNote(
  app: App,
  snapshot: WorkspaceNoteSnapshot,
  draft: string
): Promise<WorkspaceNoteSnapshot> {
  if (workspaceNoteText(draft) === workspaceNoteText(snapshot.markdown)) {
    assertFileIdentity(app, snapshot.file, snapshot.path);
    assertEditableNote(app, snapshot.file, snapshot.markdown);
    return snapshot;
  }
  return writeWorkspaceNote(app, snapshot, serializeDraft(snapshot.markdown, draft));
}

export async function writeWorkspaceNote(
  app: App,
  snapshot: WorkspaceNoteSnapshot,
  nextMarkdown: string,
  beforeWrite?: () => void
): Promise<WorkspaceNoteSnapshot> {
  const { file, path, markdown } = snapshot;
  assertFileIdentity(app, file, path);
  assertEditableNote(app, file, markdown);
  assertEditableNote(app, file, nextMarkdown);

  const savedMarkdown = await app.vault.process(file, (current) => {
    assertFileIdentity(app, file, path);
    assertEditableNote(app, file, current);

    if (current !== markdown) {
      throw new WorkspaceNoteError('conflict', 'The note changed outside this editor. Reload it before saving.');
    }

    assertNativeMarkdownViewsMatch(app, file, path, current);
    beforeWrite?.();
    return nextMarkdown;
  });

  assertFileIdentity(app, file, path);
  assertEditableNote(app, file, savedMarkdown);
  return { file, path, markdown: savedMarkdown };
}
