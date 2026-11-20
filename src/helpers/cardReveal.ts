export interface RevealLane<Item> {
  id: string;
  children: Item[];
}

export interface RevealBoard<Item> {
  children: RevealLane<Item>[];
  archive?: Item[];
  data?: { archive?: Item[] };
}

export interface BlockIdData {
  id: string;
  data?: { blockId?: unknown };
}

export type BlockTarget<Item> =
  | { status: 'found'; blockId: string; itemId: string; laneId: string; item: Item }
  | { status: 'archived'; blockId: string; item: Item }
  | { status: 'missing'; blockId: string };

/** Extract only Obsidian's block subpaths from an ephemeral view state. */
export function parseBlockSubpath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = /^#\^(.+)$/.exec(raw.trim());
  return match?.[1]?.trim() || null;
}

/** Locate a block in live lanes first, then report separately if it is archived. */
export function findBlockTarget<Item extends BlockIdData>(
  board: RevealBoard<Item>,
  blockId: string
): BlockTarget<Item> {
  for (const lane of board.children || []) {
    const item = lane.children.find((card) => card.data?.blockId === blockId);
    if (item) {
      return { status: 'found', blockId, itemId: item.id, laneId: lane.id, item };
    }
  }

  const archived = (board.data?.archive ?? board.archive ?? []).find((card) => card.data?.blockId === blockId);
  if (archived) return { status: 'archived', blockId, item: archived };

  return { status: 'missing', blockId };
}

/** Keep the block-link target visible in table data without changing the active filter. */
export function filterCardRowsForReveal<Item extends { id: string }, Row extends { item: Item }>(
  rows: Row[],
  isFilterActive: boolean,
  matches: (item: Item) => boolean,
  revealedItemId: string | null
): Row[] {
  if (!isFilterActive) return rows;
  return rows.filter((row) => row.item.id === revealedItemId || matches(row.item));
}
