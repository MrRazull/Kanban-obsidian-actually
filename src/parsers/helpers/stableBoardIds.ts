import type { Board, Item, Lane } from 'src/components/types';

interface CardRecord {
  item: Item;
  containerId: string;
  index: number;
}

function titleOf(lane: Lane): string {
  return String(lane?.data?.title ?? '');
}

function blockIdOf(item: Item): string {
  return typeof item?.data?.blockId === 'string' ? item.data.blockId.trim() : '';
}

function titleRawOf(item: Item): string {
  const title = typeof item?.data?.titleRaw === 'string' ? item.data.titleRaw : '';
  // A checkbox-bearing card can legitimately have the exact same visible
  // title as a linked task. Never transfer its session identity to the link.
  return item?.data?.taskBinding ? '\0binding:' + title : title;
}

function cardIdentity(item: Item): string {
  const blockId = blockIdOf(item);
  return blockId ? `block:${blockId}` : `title:${titleRawOf(item)}`;
}

function cardSequenceValue(item: Item): [string, string, string] {
  return [blockIdOf(item), titleRawOf(item), String(item?.data?.checkChar ?? '')];
}

function laneIdentitySequence(lane: Lane): string {
  return JSON.stringify(lane.children.map(cardIdentity));
}

function laneLiteralValue(lane: Lane): unknown[] {
  return [titleOf(lane), lane.data?.maxItems ?? null, !!lane.data?.shouldMarkItemsComplete,
    lane.children.map(cardSequenceValue)];
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  items.forEach((item) => {
    const value = key(item);
    counts.set(value, (counts.get(value) || 0) + 1);
  });
  return counts;
}

function boardCards(board: Board, laneIds: Map<Lane, string>): CardRecord[] {
  const cards: CardRecord[] = [];
  board.children.forEach((lane) => {
    const containerId = laneIds.get(lane) || lane.id;
    lane.children.forEach((item, index) => cards.push({ item, containerId, index }));
  });
  board.data.archive.forEach((item, index) => cards.push({ item, containerId: '$archive', index }));
  return cards;
}

function reconcileLaneIds(previous: Board, parsed: Board): Map<Lane, string> {
  const result = new Map<Lane, string>();
  const oldLaneIdCounts = countBy(previous.children, (lane) => lane.id);
  const oldTitleCounts = countBy(previous.children, titleOf);
  const newTitleCounts = countBy(parsed.children, titleOf);
  const oldUsed = new Set<Lane>();
  const newUsed = new Set<Lane>();

  const oldByTitle = new Map<string, Lane>();
  previous.children.forEach((lane) => {
    if (oldTitleCounts.get(titleOf(lane)) === 1 && oldLaneIdCounts.get(lane.id) === 1) {
      oldByTitle.set(titleOf(lane), lane);
    }
  });
  parsed.children.forEach((lane) => {
    if (newTitleCounts.get(titleOf(lane)) !== 1) return;
    const old = oldByTitle.get(titleOf(lane));
    if (!old || oldUsed.has(old)) return;
    result.set(lane, old.id);
    oldUsed.add(old);
    newUsed.add(lane);
  });

  const oldBySequence = new Map<string, Lane[]>();
  const newBySequence = new Map<string, Lane[]>();
  previous.children.forEach((lane) => {
    if (oldUsed.has(lane)) return;
    const sequence = laneIdentitySequence(lane);
    if (!sequence || sequence === '[]') return;
    const matches = oldBySequence.get(sequence) || [];
    matches.push(lane);
    oldBySequence.set(sequence, matches);
  });
  parsed.children.forEach((lane) => {
    if (newUsed.has(lane)) return;
    const sequence = laneIdentitySequence(lane);
    if (!sequence || sequence === '[]') return;
    const matches = newBySequence.get(sequence) || [];
    matches.push(lane);
    newBySequence.set(sequence, matches);
  });
  newBySequence.forEach((newLanes, sequence) => {
    const oldLanes = oldBySequence.get(sequence) || [];
    if (oldLanes.length !== 1 || newLanes.length !== 1) return;
    const old = oldLanes[0];
    const next = newLanes[0];
    if (oldLaneIdCounts.get(old.id) !== 1) return;
    result.set(next, old.id);
    oldUsed.add(old);
    newUsed.add(next);
  });

  const oldLiteral = JSON.stringify(previous.children.map(laneLiteralValue));
  const newLiteral = JSON.stringify(parsed.children.map(laneLiteralValue));
  if (oldLiteral === newLiteral) {
    parsed.children.forEach((lane, index) => {
      const old = previous.children[index];
      if (!old || newUsed.has(lane) || oldUsed.has(old) || oldLaneIdCounts.get(old.id) !== 1) return;
      result.set(lane, old.id);
      oldUsed.add(old);
      newUsed.add(lane);
    });
  }

  return result;
}

function preserveCardIds(previous: Board, parsed: Board, laneIds: Map<Lane, string>): Map<Item, string> {
  const oldCards = boardCards(previous, new Map(previous.children.map((lane) => [lane, lane.id])));
  const newCards = boardCards(parsed, laneIds);
  const oldIdCounts = countBy(oldCards, ({ item }) => item.id);
  const oldBlockCounts = countBy(oldCards, ({ item }) => blockIdOf(item));
  const newBlockCounts = countBy(newCards, ({ item }) => blockIdOf(item));
  const oldTitleCounts = countBy(oldCards, ({ item }) => titleRawOf(item));
  const newTitleCounts = countBy(newCards, ({ item }) => titleRawOf(item));
  const oldIdentityCounts = countBy(oldCards, ({ item }) => cardIdentity(item));
  const newIdentityCounts = countBy(newCards, ({ item }) => cardIdentity(item));
  const matched = new Map<Item, string>();
  const oldUsed = new Set<CardRecord>();
  const newUsed = new Set<CardRecord>();

  const oldByBlock = new Map<string, CardRecord>();
  oldCards.forEach((record) => {
    const block = blockIdOf(record.item);
    if (block && oldBlockCounts.get(block) === 1 && oldIdCounts.get(record.item.id) === 1) oldByBlock.set(block, record);
  });
  newCards.forEach((record) => {
    const block = blockIdOf(record.item);
    if (!block || newBlockCounts.get(block) !== 1) return;
    const old = oldByBlock.get(block);
    if (!old || oldUsed.has(old)) return;
    matched.set(record.item, old.item.id);
    oldUsed.add(old);
    newUsed.add(record);
  });

  const unmatchedOld = oldCards.filter((record) => !oldUsed.has(record));
  const unmatchedNew = newCards.filter((record) => !newUsed.has(record));
  const unmatchedOldTitleCounts = countBy(unmatchedOld, ({ item }) => titleRawOf(item));
  const unmatchedNewTitleCounts = countBy(unmatchedNew, ({ item }) => titleRawOf(item));
  const oldByTitle = new Map<string, CardRecord>();
  unmatchedOld.forEach((record) => {
    const title = titleRawOf(record.item);
    if (oldTitleCounts.get(title) === 1 && unmatchedOldTitleCounts.get(title) === 1) oldByTitle.set(title, record);
  });
  unmatchedNew.forEach((record) => {
    const title = titleRawOf(record.item);
    if (newTitleCounts.get(title) !== 1 || unmatchedNewTitleCounts.get(title) !== 1) return;
    const old = oldByTitle.get(title);
    if (!old || oldUsed.has(old)) return;
    matched.set(record.item, old.item.id);
    oldUsed.add(old);
    newUsed.add(record);
  });

  const oldContainers = new Map<string, CardRecord[]>();
  const newContainers = new Map<string, CardRecord[]>();
  oldCards.forEach((record) => {
    const list = oldContainers.get(record.containerId) || [];
    list.push(record);
    oldContainers.set(record.containerId, list);
  });
  newCards.forEach((record) => {
    const list = newContainers.get(record.containerId) || [];
    list.push(record);
    newContainers.set(record.containerId, list);
  });

  newContainers.forEach((newSequence, containerId) => {
    const oldSequence = oldContainers.get(containerId);
    if (!oldSequence || oldSequence.length !== newSequence.length) return;
    oldSequence.sort((left, right) => left.index - right.index);
    newSequence.sort((left, right) => left.index - right.index);
    if (JSON.stringify(oldSequence.map(({ item }) => cardSequenceValue(item))) !==
      JSON.stringify(newSequence.map(({ item }) => cardSequenceValue(item)))) return;

    oldSequence.forEach((old, index) => {
      const next = newSequence[index];
      if (oldUsed.has(old) || newUsed.has(next) || oldIdCounts.get(old.item.id) !== 1) return;
      const identity = cardIdentity(old.item);
      if ((oldIdentityCounts.get(identity) || 0) < 2 && (newIdentityCounts.get(identity) || 0) < 2) return;
      if (identity !== cardIdentity(next.item)) return;
      matched.set(next.item, old.item.id);
      oldUsed.add(old);
      newUsed.add(next);
    });
  });

  return matched;
}

/** Reconcile freshly parsed IDs without mutating either board or its symbol snapshots. */
export function reconcileStableBoardIds(previous: Board, parsed: Board): Board {
  const laneIds = reconcileLaneIds(previous, parsed);
  const cardIds = preserveCardIds(previous, parsed, laneIds);
  const children = parsed.children.map((lane) => {
    const nextId = laneIds.get(lane);
    const nextItems = lane.children.map((item) => {
      const itemId = cardIds.get(item);
      return itemId && itemId !== item.id ? { ...item, id: itemId } : item;
    });
    const laneId = nextId || lane.id;
    return laneId !== lane.id || nextItems.some((item, index) => item !== lane.children[index])
      ? { ...lane, id: laneId, children: nextItems }
      : lane;
  });
  const nextArchive = parsed.data.archive.map((item) => {
    const itemId = cardIds.get(item);
    return itemId && itemId !== item.id ? { ...item, id: itemId } : item;
  });
  const archiveChanged = nextArchive.some((item, index) => item !== parsed.data.archive[index]);
  const childrenChanged = children.some((lane, index) => lane !== parsed.children[index]);
  if (!childrenChanged && !archiveChanged) return parsed;
  return {
    ...parsed,
    children,
    data: archiveChanged ? { ...parsed.data, archive: nextArchive } : parsed.data,
  };
}
