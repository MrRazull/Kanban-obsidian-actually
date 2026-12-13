import type { StateManager } from '../StateManager';
import type { Item, ItemData } from '../components/types';

export type TaskBindingRef = { path: string; blockId: string };

declare module '../components/types' {
  interface ItemData {
    /** Present only for a dedicated list entry without a task checkbox. */
    taskBinding?: true;
  }
}

// The source block ID is part of the link. It must never become the ID of
// the board card. Do not normalize paths: a different path means another file.
const bindingPattern = /^\[kanban-task:: \[\[([^\[\]#^|\\:\x00-\x1f]+)#\^([a-zA-Z0-9-]+)\]\]\]$/;

export function bindingRef(titleRaw: string): TaskBindingRef | null {
  if (typeof titleRaw !== 'string') return null;
  const match = bindingPattern.exec(titleRaw);
  if (!match) return null;
  const [, target, blockId] = match;
  if (
    /\.md$/i.test(target) ||
    target.split('/').some((part) => !part || part === '.' || part === '..' || part.trim() !== part)
  )
    return null;
  return { path: target + '.md', blockId };
}

export function bindingTitle(ref: TaskBindingRef): string {
  const title = '[kanban-task:: [[' + ref.path.slice(0, -3) + '#^' + ref.blockId + ']]]';
  const parsed = bindingRef(title);
  if (!parsed || parsed.path !== ref.path || parsed.blockId !== ref.blockId) {
    throw new Error('Invalid Kanban task reference');
  }
  return title;
}

export function itemBinding(item: Item): TaskBindingRef | null {
  return item?.data?.taskBinding === true ? bindingRef(item.data.titleRaw) : null;
}

export function bindingData(ref: TaskBindingRef): ItemData {
  const titleRaw = bindingTitle(ref);
  return {
    taskBinding: true,
    titleRaw,
    title: titleRaw,
    titleSearchRaw: titleRaw,
    titleSearch: titleRaw.toLocaleLowerCase(),
    checked: false,
    checkChar: ' ',
    metadata: { tags: [] },
  };
}

export function makeBindingItem(manager: StateManager, ref: TaskBindingRef): Item {
  const data = bindingData(ref);
  // Use the parser for the same fresh item identity as an ordinary card,
  // bypassing getNewItem's creation date and unrelated metadata parsing.
  const item = manager.parser.newItem(data.titleRaw, ' ');
  return { ...item, data };
}
