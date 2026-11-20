import type { TAbstractFile, TFile, Vault } from 'obsidian';

import {
  normalizeBoardStructurePresets,
  type BoardStructurePreset,
  type BoardStructurePresetInput,
} from '../helpers/boardStructurePresets';
import {
  getDefaultW2KanbanSettings,
  normalizeVaultPath,
  reportW2SettingProblem,
  resolveW2Path,
  W2_DEFAULT_DATA_FOLDER,
  W2_DEFAULT_PRESETS_FILE,
  type W2KanbanSettings,
} from '../settings/w2Settings';

const DOCUMENT_VERSION = 1;
const PRESETS_FENCE = 'kanban-presets';
const NO_PROCESS_WRITE = Object.freeze({ kind: 'kanban-presets-no-write' });

const PRESETS_BLOCK_RE = /^([ \t]*```kanban-presets[ \t]*)(\r?\n)([\s\S]*?)^([ \t]*```[ \t]*)(?=\r?$)/gm;
const PRESETS_OPEN_RE = /^[ \t]*```kanban-presets\b.*$/gm;

export type PresetSettingsGetter = (section?: string) => W2KanbanSettings;

export interface BoardStructurePresetStoreOptions {
  vault: Pick<Vault, 'getAbstractFileByPath' | 'read' | 'create' | 'createFolder' | 'process'>;
  /** Return the already merged global/board effective W2 settings. */
  getEffectiveSettings: PresetSettingsGetter;
  /** Reads data.json's legacy key; the store never clears or rewrites it. */
  getLegacyPresets?: () => unknown;
}

interface ParsedDocument {
  presets: BoardStructurePreset[];
  block: RegExpExecArray | null;
}

export class BoardStructurePresetDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BoardStructurePresetDocumentError';
  }
}

/**
 * Vault-backed structure preset store.
 *
 * Loading is read-only. Legacy `board-structure-presets` values are exposed in
 * the initial cache when the shared file does not exist, but are migrated only
 * by an explicit `migrateLegacy()` call. The legacy value itself is untouched.
 */
export class BoardStructurePresetStore {
  private readonly vault: BoardStructurePresetStoreOptions['vault'];
  private readonly getEffectiveSettings: PresetSettingsGetter;
  private readonly getLegacyPresets: () => unknown;
  private readonly cache = new Map<string, BoardStructurePreset[]>();
  private readonly errors = new Map<string, string>();
  private readonly legacyFallbackPaths = new Set<string>();

  constructor(options: BoardStructurePresetStoreOptions) {
    this.vault = options.vault;
    this.getEffectiveSettings = options.getEffectiveSettings;
    this.getLegacyPresets = options.getLegacyPresets || (() => []);
  }

  /** Return the effective markdown path selected for a vault section. */
  getFilePath(section?: string): string {
    const settings = this.settings(section);
    const shared = this.sharedPath(settings);

    if (section && settings['kanban-presets-by-section'] === true) {
      const sectionPath = normalizeVaultPath(section);
      const sectionMap = settings['kanban-presets-section-map'];

      if (sectionPath.ok && isPlainObject(sectionMap)) {
        let selected: { path: unknown; length: number } | undefined;

        for (const [rawSection, rawPath] of Object.entries(sectionMap)) {
          const mappedSection = normalizeVaultPath(rawSection);
          if (!mappedSection.ok) continue;

          const isExact = mappedSection.value === sectionPath.value;
          const isAncestor = sectionPath.value.startsWith(`${mappedSection.value}/`);
          if (!isExact && !isAncestor) continue;

          if (!selected || isExact || mappedSection.value.length > selected.length) {
            selected = { path: rawPath, length: mappedSection.value.length };
          }
        }

        if (selected) {
          const path = resolveW2Path(selected.path, shared, 'kanban-presets-section-map');
          return this.markdownPath(path, shared, 'kanban-presets-section-map');
        }
      }
    }

    return shared;
  }

  /**
   * Read and cache the shared file and, for the global settings object, all
   * configured section files. This method never creates or modifies files.
   */
  async load(section?: string): Promise<void> {
    const settings = this.settings(section);
    const sharedPath = this.sharedPath(settings);
    const paths = new Set<string>([this.getFilePath(section)]);

    if (!section && settings['kanban-presets-by-section'] === true) {
      const sectionMap = settings['kanban-presets-section-map'];
      if (isPlainObject(sectionMap)) {
        for (const rawPath of Object.values(sectionMap)) {
          const path = resolveW2Path(rawPath, sharedPath, 'kanban-presets-section-map');
          paths.add(this.markdownPath(path, sharedPath, 'kanban-presets-section-map'));
        }
      }
    }

    for (const path of paths) {
      await this.loadPath(path, path === sharedPath);
    }
  }

  /** Synchronous copy of the cached presets for the current effective path. */
  getPresets(section?: string): BoardStructurePreset[] {
    const presets = this.cache.get(this.getFilePath(section)) || [];
    return clonePresets(presets);
  }

  /** Last read/parse error for the effective file, if any. */
  getError(section?: string): string | undefined {
    return this.errors.get(this.getFilePath(section));
  }

  /**
   * Explicitly migrate the legacy data.json key to the shared presets file.
   * Returns true only if this call created the file. Existing malformed
   * markdown is never replaced.
   */
  async migrateLegacy(): Promise<boolean> {
    const path = this.sharedPath(this.settings());
    try {
      const presets = normalizeLegacy(this.getLegacyPresets());
      const existing = this.getFile(path);

      if (existing) {
        const content = await this.vault.read(existing);
        const parsed = parsePresetDocument(content);
        this.setCache(path, parsed.presets);
        this.errors.delete(path);
        this.legacyFallbackPaths.delete(path);
        if (parsed.block || !presets.length) return false;
        return this.processSave(existing, path, presets);
      }

      if (!presets.length) {
        this.setCache(path, []);
        this.errors.delete(path);
        return false;
      }

      await this.ensureParentFolders(path);
      // A second lookup avoids replacing a document created while folders were
      // being prepared. The new file remains the source of truth if it appeared.
      const racedFile = this.getFile(path);
      if (racedFile) {
        const content = await this.vault.read(racedFile);
        const parsed = parsePresetDocument(content);
        this.setCache(path, parsed.presets);
        this.errors.delete(path);
        if (parsed.block) return false;
        return this.processSave(racedFile, path, presets);
      }

      await this.vault.create(path, renderPresetDocument(presets));
      this.setCache(path, presets);
      this.errors.delete(path);
      this.legacyFallbackPaths.delete(path);
      return true;
    } catch (error) {
      this.errors.set(path, errorMessage(error));
      throw error;
    }
  }

  /**
   * Explicitly save a preset list to the effective section file. Only the
   * kanban-presets fenced JSON body is replaced; all surrounding Markdown is
   * preserved. Returns false when the resulting file is byte-identical.
   */
  async savePresets(values: unknown, section?: string): Promise<boolean> {
    const path = this.getFilePath(section);
    const presets = normalizeForSave(values);
    const existing = this.getFile(path);

    if (!existing) {
      const previous = this.cache.get(path) || [];
      const shouldPersistEmpty = this.legacyFallbackPaths.has(path) && previous.length > 0;
      if (!presets.length && !shouldPersistEmpty) {
        this.setCache(path, []);
        return false;
      }

      await this.ensureParentFolders(path);
      const racedFile = this.getFile(path);
      if (racedFile) return this.processSave(racedFile, path, presets);

      await this.vault.create(path, renderPresetDocument(presets));
      this.setCache(path, presets);
      return true;
    }

    return this.processSave(existing, path, presets);
  }

  /**
   * Refresh a cached file after the host's vault `modify` event. This is
   * read-only and returns false when the path is not currently cached.
   */
  async handleModify(filePath: string): Promise<boolean> {
    const normalized = normalizeVaultPath(filePath);
    if (!normalized.ok || !this.cache.has(normalized.value)) return false;

    await this.loadPath(normalized.value, false);
    return true;
  }

  private settings(section?: string): W2KanbanSettings {
    return {
      ...getDefaultW2KanbanSettings(),
      ...(this.getEffectiveSettings(section) || {}),
    };
  }

  private sharedPath(settings: W2KanbanSettings): string {
    const dataFolder = resolveW2Path(
      settings['kanban-data-folder'],
      W2_DEFAULT_DATA_FOLDER,
      'kanban-data-folder'
    );
    const fallback = `${dataFolder}/${W2_DEFAULT_PRESETS_FILE}`;
    const path = resolveW2Path(settings['kanban-presets-path'], fallback, 'kanban-presets-path');
    return this.markdownPath(path, fallback, 'kanban-presets-path');
  }

  private markdownPath(path: string, fallback: string, key: string): string {
    if (path.toLocaleLowerCase().endsWith('.md')) return path;
    reportW2SettingProblem(key, 'not-markdown-file');
    return fallback;
  }

  private async loadPath(path: string, allowLegacyFallback: boolean): Promise<void> {
    try {
      const file = this.getFile(path);
      if (!file) {
        if (allowLegacyFallback) {
          const legacy = normalizeLegacy(this.getLegacyPresets());
          this.setCache(path, legacy);
          if (legacy.length) this.legacyFallbackPaths.add(path);
        } else {
          this.setCache(path, []);
        }
        this.errors.delete(path);
        return;
      }

      const content = await this.vault.read(file);
      const parsed = parsePresetDocument(content);
      this.setCache(path, parsed.presets);
      this.errors.delete(path);
      this.legacyFallbackPaths.delete(path);
    } catch (error) {
      this.errors.set(path, errorMessage(error));
      if (!this.cache.has(path)) this.cache.set(path, []);
    }
  }

  private async processSave(file: TFile, path: string, presets: BoardStructurePreset[]): Promise<boolean> {
    let parsedResult: BoardStructurePreset[] | undefined;

    try {
      await this.vault.process(file, (current) => {
        const parsed = parsePresetDocument(current);
        const next = writePresetDocument(current, presets, parsed.block);
        parsedResult = presets;
        if (next === current) throw NO_PROCESS_WRITE;
        return next;
      });
      this.setCache(path, parsedResult || presets);
      this.errors.delete(path);
      this.legacyFallbackPaths.delete(path);
      return true;
    } catch (error) {
      if (error === NO_PROCESS_WRITE) {
        this.setCache(path, parsedResult || presets);
        this.errors.delete(path);
        this.legacyFallbackPaths.delete(path);
        return false;
      }

      this.errors.set(path, errorMessage(error));
      throw error;
    }
  }

  private getFile(path: string): TFile | null {
    const abstract = this.vault.getAbstractFileByPath(path);
    if (!abstract) return null;
    if (!isFile(abstract)) {
      throw new BoardStructurePresetDocumentError(`Preset path is not a file: ${path}`);
    }
    return abstract;
  }

  private async ensureParentFolders(path: string): Promise<void> {
    const segments = path.split('/');
    segments.pop();
    let current = '';

    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      const existing = this.vault.getAbstractFileByPath(current);
      if (existing) {
        if (isFile(existing)) {
          throw new BoardStructurePresetDocumentError(`Preset parent is a file: ${current}`);
        }
        continue;
      }
      await this.vault.createFolder(current);
    }
  }

  private setCache(path: string, presets: BoardStructurePreset[]): void {
    this.cache.set(path, clonePresets(presets));
  }
}

function parsePresetDocument(markdown: string): ParsedDocument {
  const openers = collectMatches(markdown, PRESETS_OPEN_RE);
  const blocks = collectMatches(markdown, PRESETS_BLOCK_RE);

  if (openers.length !== blocks.length || blocks.length > 1) {
    throw new BoardStructurePresetDocumentError(
      `Expected at most one complete \`\`\`${PRESETS_FENCE}\`\`\` block`
    );
  }

  if (!blocks.length) return { presets: [], block: null };

  const block = blocks[0];
  const body = block[3].trim();
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    throw new BoardStructurePresetDocumentError(`Malformed ${PRESETS_FENCE} JSON: ${errorMessage(error)}`);
  }

  if (!isPlainObject(value) || value.version !== DOCUMENT_VERSION || !Array.isArray(value.presets)) {
    throw new BoardStructurePresetDocumentError(
      `${PRESETS_FENCE} JSON must contain version ${DOCUMENT_VERSION} and a presets array`
    );
  }
  if (Object.keys(value).some((key) => key !== 'version' && key !== 'presets')) {
    throw new BoardStructurePresetDocumentError(`Unknown field in ${PRESETS_FENCE} JSON`);
  }

  for (const preset of value.presets) {
    if (!isPlainObject(preset)) {
      throw new BoardStructurePresetDocumentError('Preset entries must be objects');
    }
    if (Object.keys(preset).some((key) => !['id', 'name', 'lanes', 'folder', 'template'].includes(key))) {
      throw new BoardStructurePresetDocumentError('Unknown field in a structure preset');
    }
    if (typeof preset.id !== 'string' || !preset.id.trim()) {
      throw new BoardStructurePresetDocumentError('Each stored preset must have a non-empty id');
    }
    if (typeof preset.name !== 'string' || !Array.isArray(preset.lanes)
        || !preset.lanes.every((lane) => typeof lane === 'string')
        || ('folder' in preset && typeof preset.folder !== 'string')
        || ('template' in preset && typeof preset.template !== 'string')) {
      throw new BoardStructurePresetDocumentError('Stored preset fields have invalid types');
    }
  }

  const presets = normalizeBoardStructurePresets(value.presets as BoardStructurePresetInput[]);
  if (presets.length !== value.presets.length) {
    throw new BoardStructurePresetDocumentError('Preset list contains invalid or duplicate entries');
  }
  const ids = new Set<string>();
  for (const preset of presets) {
    if (ids.has(preset.id)) {
      throw new BoardStructurePresetDocumentError(`Duplicate structure preset id: ${preset.id}`);
    }
    ids.add(preset.id);
  }

  return { presets, block };
}

function collectMatches(value: string, expression: RegExp): RegExpExecArray[] {
  expression.lastIndex = 0;
  const matches: RegExpExecArray[] = [];
  let match = expression.exec(value);

  while (match) {
    matches.push(match);
    match = expression.exec(value);
  }

  return matches;
}

function writePresetDocument(
  markdown: string,
  presets: BoardStructurePreset[],
  block: RegExpExecArray | null
): string {
  if (!block) {
    if (!presets.length) return markdown;
    return appendPresetBlock(markdown, presets);
  }

  const eol = block[2];
  const bodyStart = (block.index || 0) + block[1].length + eol.length;
  const bodyEnd = bodyStart + block[3].length;
  const body = `${JSON.stringify({ version: DOCUMENT_VERSION, presets }, null, 2)}${eol}`;
  return markdown.slice(0, bodyStart) + body + markdown.slice(bodyEnd);
}

function appendPresetBlock(markdown: string, presets: BoardStructurePreset[]): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
  const fence = String.fromCharCode(96).repeat(3);
  const needsSeparator = markdown.length > 0 && !markdown.endsWith('\n') && !markdown.endsWith('\r');
  const separator = needsSeparator ? `${eol}${eol}` : '';
  const block = `${fence}${PRESETS_FENCE}${eol}${JSON.stringify(
    { version: DOCUMENT_VERSION, presets },
    null,
    2
  )}${eol}${fence}${eol}`;
  return `${markdown}${separator}${block}`;
}

function renderPresetDocument(presets: BoardStructurePreset[]): string {
  return appendPresetBlock('', presets);
}

function normalizeLegacy(value: unknown): BoardStructurePreset[] {
  return normalizeBoardStructurePresets(value);
}

function normalizeForSave(value: unknown): BoardStructurePreset[] {
  if (!Array.isArray(value)) {
    throw new BoardStructurePresetDocumentError('Presets to save must be an array');
  }
  const presets = normalizeBoardStructurePresets(value as BoardStructurePresetInput[]);
  if (presets.length !== value.length) {
    throw new BoardStructurePresetDocumentError('Presets to save contain invalid or duplicate entries');
  }
  const ids = new Set<string>();
  for (const preset of presets) {
    if (ids.has(preset.id)) {
      throw new BoardStructurePresetDocumentError(`Duplicate structure preset id: ${preset.id}`);
    }
    ids.add(preset.id);
  }
  return presets;
}

function clonePresets(presets: BoardStructurePreset[]): BoardStructurePreset[] {
  return presets.map((preset) => ({ ...preset, lanes: [...preset.lanes] }));
}

function isFile(value: TAbstractFile): value is TFile {
  return typeof (value as TFile).extension === 'string';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
