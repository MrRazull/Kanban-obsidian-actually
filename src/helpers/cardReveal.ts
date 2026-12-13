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

/** Coordinates from search are never stored in Markdown. IDs are local to the live board. */
export interface CardLocator {
  board: string;
  lane: string;
  text: string;
  checkChar?: string;
  blockId?: string;
}

export interface LocatedCard extends CardLocator {
  itemId: string;
  laneId: string;
  laneNumber: number;
  cardNumber: number;
  previous: string;
}

export function locateCards(board: import('../components/types').Board, path: string, expected: CardLocator): LocatedCard[] {
  const found: LocatedCard[] = [];
  if (expected.board !== path) return found;
  board.children.forEach((lane, column) => {
    if (lane.data.title !== expected.lane) return;
    lane.children.forEach((item, row) => {
      if (item.data.titleRaw !== expected.text || item.data.checkChar !== expected.checkChar ||
          (item.data.blockId || '') !== (expected.blockId || '')) return;
      found.push({
        board: path, lane: expected.lane, text: expected.text, checkChar: expected.checkChar, blockId: expected.blockId,
        itemId: item.id, laneId: lane.id, laneNumber: column + 1, cardNumber: row + 1,
        previous: lane.children[row - 1]?.data.titleRaw.split(/\r?\n/, 1)[0].slice(0, 60) || '',
      });
    });
  });
  return found;
}

export function confirmLocatedCard(
  board: import('../components/types').Board, path: string, target: LocatedCard, matchCount: number
): LocatedCard | null {
  const matches = locateCards(board, path, target);
  if (matches.length !== matchCount) return null;
  return matches.find(card => card.itemId === target.itemId && card.laneId === target.laneId &&
    (matchCount === 1 || (card.cardNumber === target.cardNumber && card.laneNumber === target.laneNumber &&
      card.previous === target.previous))) ?? null;
}
