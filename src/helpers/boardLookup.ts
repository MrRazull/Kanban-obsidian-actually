/**
 * K01 — поиск карточки по актуальному id в текущем дереве доски.
 *
 * Путь карточки мог измениться за время `await` (перемещение между списками,
 * вставка соседей), поэтому обновление адресуется по id, а не по сохранённому
 * заранее `Path`. Модуль не импортирует `obsidian` и тестируется в Node.
 */

export interface BoardLike<T> {
  children: Array<{ children: T[] }>;
}

export interface ItemLocation<T> {
  item: T;
  path: number[];
}

export function findItemLocation<T extends { id: string; children?: T[] }>(
  board: BoardLike<T>,
  itemId: string
): ItemLocation<T> | null {
  if (!board || !Array.isArray(board.children) || !itemId) return null;

  for (let laneIndex = 0; laneIndex < board.children.length; laneIndex++) {
    const lane = board.children[laneIndex];
    if (!lane || !Array.isArray(lane.children)) continue;

    const stack: Array<ItemLocation<T>> = [];

    for (let itemIndex = lane.children.length - 1; itemIndex >= 0; itemIndex--) {
      stack.push({ item: lane.children[itemIndex], path: [laneIndex, itemIndex] });
    }

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      if (current.item.id === itemId) return current;

      const children = current.item.children;
      if (!Array.isArray(children)) continue;

      for (let childIndex = children.length - 1; childIndex >= 0; childIndex--) {
        stack.push({
          item: children[childIndex],
          path: [...current.path, childIndex],
        });
      }
    }
  }

  return null;
}
