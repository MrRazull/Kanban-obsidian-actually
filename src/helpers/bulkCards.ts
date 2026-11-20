import type { Board, Item } from 'src/components/types';
import { appendAndLimitArchive, type ArchiveLimit } from './archiveLimit';

export type BulkCardAction =
  | { kind: 'move'; laneId: string }
  | { kind: 'archive' };

export class BulkCardConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkCardConflictError';
  }
}

interface LocatedCard {
  item: Item;
  laneIndex: number;
  itemIndex: number;
}

function selectedCardsInBoardOrder(board: Board, selectedIds: Set<string>, allowArchived: boolean): LocatedCard[] {
  const matches: LocatedCard[] = [];
  const counts = new Map<string, number>();
  board.children.forEach((lane, laneIndex) => {
    lane.children.forEach((item, itemIndex) => {
      if (!selectedIds.has(item.id)) return;
      counts.set(item.id, (counts.get(item.id) || 0) + 1);
      matches.push({ item, laneIndex, itemIndex });
    });
  });
  board.data.archive.forEach((item) => {
    if (selectedIds.has(item.id)) counts.set(item.id, (counts.get(item.id) || 0) + 1);
  });

  const byId = new Map(matches.map((match) => [match.item.id, match]));
  selectedIds.forEach((id) => {
    if (counts.get(id) !== 1 || (!byId.has(id) && !allowArchived)) {
      throw new BulkCardConflictError(`Selected card "${id}" is missing or ambiguous.`);
    }
  });

  return matches;
}

/** Build one immutable desired board for a selected move/archive transaction. */
export function applyBulkCardAction(
  board: Board,
  selectedIds: readonly string[],
  action: BulkCardAction,
  archiveLimit?: ArchiveLimit
): Board | null {
  if (!board || !Array.isArray(board.children) || !board.data || !Array.isArray(board.data.archive)) {
    throw new BulkCardConflictError('The current board is invalid.');
  }
  if (!Array.isArray(selectedIds)) throw new BulkCardConflictError('Selected card IDs must be an array.');
  const selected = new Set<string>();
  selectedIds.forEach((id) => {
    if (typeof id !== 'string' || !id) throw new BulkCardConflictError('Selected card IDs must be non-empty strings.');
    selected.add(id);
  });
  if (!selected.size) return null;

  if (!action || (action.kind !== 'move' && action.kind !== 'archive')) {
    throw new BulkCardConflictError('Bulk action is invalid.');
  }
  const locations = selectedCardsInBoardOrder(board, selected, action.kind === 'archive');
  if (!locations.length) return null;

  if (action.kind === 'archive') {
    const cards = locations.map(({ item }) => item);
    const nextChildren = board.children.map((lane) => ({
      ...lane,
      children: lane.children.filter((item) => !selected.has(item.id)),
    }));
    return {
      ...board,
      children: nextChildren,
      data: {
        ...board.data,
        archive: appendAndLimitArchive(board.data.archive, cards, archiveLimit),
      },
    };
  }

  if (typeof action.laneId !== 'string' || !action.laneId) {
    throw new BulkCardConflictError('A destination lane ID is required.');
  }
  const targetLanes = board.children.filter((lane) => lane.id === action.laneId);
  if (targetLanes.length !== 1) {
    throw new BulkCardConflictError(`Destination lane "${action.laneId}" is missing or ambiguous.`);
  }
  const targetLaneIndex = board.children.findIndex((lane) => lane.id === action.laneId);
  const targetIds = new Set(
    locations.filter((location) => location.laneIndex === targetLaneIndex).map(({ item }) => item.id)
  );
  const incoming = locations.filter((location) => location.laneIndex !== targetLaneIndex);
  if (!incoming.length) return null;

  const beforeAnchors = new Map<string, Item[]>();
  const afterAnchors = new Map<string, Item[]>();
  let previousAnchor: string | undefined;
  let group: Item[] = [];
  locations.forEach(({ item }) => {
    if (!targetIds.has(item.id)) {
      group.push(item);
      return;
    }
    if (previousAnchor === undefined) beforeAnchors.set(item.id, group);
    else afterAnchors.set(previousAnchor, group);
    previousAnchor = item.id;
    group = [];
  });
  if (previousAnchor !== undefined && group.length) afterAnchors.set(previousAnchor, group);

  const targetItems = board.children[targetLaneIndex].children;
  const movedTarget: Item[] = [];
  targetItems.forEach((item) => {
    const before = beforeAnchors.get(item.id);
    if (before) movedTarget.push(...before);
    movedTarget.push(item);
    const after = afterAnchors.get(item.id);
    if (after) movedTarget.push(...after);
  });
  if (!targetIds.size) movedTarget.push(...incoming.map(({ item }) => item));

  const nextChildren = board.children.map((lane, laneIndex) => {
    if (laneIndex === targetLaneIndex) return { ...lane, children: movedTarget };
    const hasIncoming = locations.some((location) => location.laneIndex === laneIndex);
    return hasIncoming
      ? { ...lane, children: lane.children.filter((item) => !selected.has(item.id)) }
      : lane;
  });
  return { ...board, children: nextChildren };
}
