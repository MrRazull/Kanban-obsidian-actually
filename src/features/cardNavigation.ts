import type { TFile } from 'obsidian';

import type { Board, Item } from '../components/types';
import type KanbanPlugin from '../main';

function cardLine(line: string) {
  // Subtasks, block quotes and continuation lines are never independent cards.
  const match = /^[-*+] \[([^\]\r\n])\][ \t]+([^\r\n]+)$/.exec(line);
  if (!match) return null;
  const suffix = /[ \t]+\^([a-zA-Z0-9-]+)$/.exec(match[2].trimEnd());
  const title = match[2].slice(0, suffix?.index).trim();
  return title ? { checkChar: match[1], title, blockId: suffix?.[1] } : null;
}

export function findBoardTask(board: Board, line: string): Item | undefined {
  const task = cardLine(line);
  if (!task) return;
  const matches = ({ data }: Item) =>
    data.checkChar === task.checkChar &&
    (!task.blockId || task.blockId === data.blockId) &&
    data.titleRaw.split(/\r?\n/, 1)[0].trim() === task.title;
  if (board.data.archive?.some(matches)) return;
  let found: Item | undefined;
  for (const lane of board.children) {
    for (const item of lane.children) {
      if (!matches(item)) continue;
      if (found) return;
      found = item;
    }
  }
  return found;
}

/** Navigation never writes. Only explicit link() can add an anchor and a board entry. */
export function createCardNavigation(plugin: KanbanPlugin) {
  const boardFile = (path: string, line: string): TFile | null => {
    if (!cardLine(line)) return null;
    const file = plugin.app.vault.getFileByPath(path);
    if (!file || file.path !== path || file.extension !== 'md') return null;
    return plugin.app.metadataCache.getFileCache(file)?.frontmatter?.['kanban-plugin'] ? file : null;
  };

  // Tasks can distinguish closing a board picker from a stale or ambiguous source.
  const openWithResult = async (path: string, line: string): Promise<boolean | null> => {
    try {
      if (plugin.taskBindings?.canOpen(path, line)) return await plugin.taskBindings.open(path, line);
      const file = boardFile(path, line);
      if (!file) return false;
      const { board } = await plugin.runtime.readBoard(file);
      const item = findBoardTask(board, line);
      if (!item || boardFile(path, line) !== file) return false;
      return await plugin.runtime.openLocatedCard(file, item.id, (fresh) =>
        boardFile(path, line) === file && findBoardTask(fresh, line)?.id === item.id
      );
    } catch {
      return false;
    }
  };

  return {
    canOpen: (path: string, line: string) =>
      !!plugin.taskBindings?.canOpen(path, line) || !!boardFile(path, line),
    canLink: (path: string, line: string) => !!plugin.taskBindings?.canLink(path, line),
    link: (path: string, line: string, lineNumber: number) => plugin.taskBindings.link(path, line, lineNumber),
    openWithResult,
    open: async (path: string, line: string) => (await openWithResult(path, line)) === true,
  };
}
