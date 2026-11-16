/**
 * K03: независимая копия сущности доски.
 *
 * Копия должна быть самостоятельным поддеревом: собственные entity id у всех
 * элементов (иначе два элемента на доске делят один id и правки/DnD путаются),
 * собственный Markdown block-id у карточки (иначе две карточки ссылаются на один
 * блок), но сохранённые пользовательские поля — заголовок, чек-символ, даты,
 * теги, порядок и ссылка на ту же заметку.
 *
 * Модуль намеренно не зависит от `obsidian`: его проверяют unit-тесты.
 */

export interface CloneableEntity {
  id: string;
  type?: string;
  children?: CloneableEntity[];
  data?: Record<string, unknown> | null;
}

export interface CloneEntityOptions {
  /** Источник новых entity id. */
  makeId: () => string;
  /** Источник новых Markdown block-id. */
  makeBlockId?: () => string;
}

/** Поля карточки, которые обязаны пережить копирование без изменений. */
export const PRESERVED_ITEM_FIELDS = [
  'title',
  'titleRaw',
  'checkChar',
  'titleSearch',
  'metadata',
] as const;

/**
 * Глубокая копия сущности с новыми id.
 *
 * Копируется только сериализуемое содержимое: DOM, preview-кэш, состояние
 * редактирования и observer-ссылки живут вне entity и не переносятся.
 */
export const cloneEntityTree = <T extends CloneableEntity>(
  entity: T,
  options: CloneEntityOptions
): T => {
  const { makeId, makeBlockId } = options;
  const clone: Record<string, unknown> = {
    ...(entity as Record<string, unknown>),
    id: makeId(),
  };

  if (Array.isArray(entity.children)) {
    clone.children = entity.children.map((child) => cloneEntityTree(child, options));
  }

  if (entity.data && typeof entity.data === 'object') {
    const data = { ...(entity.data as Record<string, unknown>) };

    if (typeof data.blockId === 'string' && data.blockId.length > 0) {
      data.blockId = makeBlockId ? makeBlockId() : makeId();
    }

    clone.data = data;
  }

  return clone as T;
};

/** Все entity id в поддереве, включая корень. */
export const collectEntityIds = (entity: CloneableEntity): string[] => {
  const ids = [entity.id];

  if (Array.isArray(entity.children)) {
    entity.children.forEach((child) => ids.push(...collectEntityIds(child)));
  }

  return ids;
};

/** Все Markdown block-id в поддереве. */
export const collectBlockIds = (entity: CloneableEntity): string[] => {
  const blockIds: string[] = [];
  const own = entity.data && (entity.data as Record<string, unknown>).blockId;

  if (typeof own === 'string' && own.length > 0) {
    blockIds.push(own);
  }

  if (Array.isArray(entity.children)) {
    entity.children.forEach((child) => blockIds.push(...collectBlockIds(child)));
  }

  return blockIds;
};

/** Дубликаты в списке (для проверок уникальности после копирования). */
export const findDuplicates = (values: string[]): string[] => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  values.forEach((value) => {
    if (seen.has(value)) {
      duplicates.add(value);
    } else {
      seen.add(value);
    }
  });

  return [...duplicates];
};

/** Проверка, что копия независима: id и block-id не пересекаются с источником. */
export const isIndependentCopy = (
  source: CloneableEntity,
  copy: CloneableEntity
): { uniqueIds: boolean; uniqueBlockIds: boolean } => {
  const sourceIds = new Set(collectEntityIds(source));
  const sourceBlocks = new Set(collectBlockIds(source));

  return {
    uniqueIds: collectEntityIds(copy).every((id) => !sourceIds.has(id)),
    uniqueBlockIds: collectBlockIds(copy).every((id) => !sourceBlocks.has(id)),
  };
};
