export interface BoardWriteQueueState {
  tail: Promise<void>;
}

type FileQueueRegistry = WeakMap<object, BoardWriteQueueState>;

const registryKey = Symbol.for('obsidian-kanban.writeQueues');

function registryFor(vault: object): FileQueueRegistry {
  const host = vault as { [key: symbol]: unknown };
  if (Object.prototype.hasOwnProperty.call(vault, registryKey)) {
    const existing = host[registryKey];
    if (existing instanceof WeakMap) return existing as FileQueueRegistry;
    throw new TypeError('Vault board write queue registry has an invalid value.');
  }

  const registry: FileQueueRegistry = new WeakMap<object, BoardWriteQueueState>();
  Object.defineProperty(vault, registryKey, {
    value: registry,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return registry;
}

/** Shared queue state for one exact vault and file object pair. */
export function getBoardWriteQueueState(vault: object, file: object): BoardWriteQueueState {
  if (!vault || typeof vault !== 'object') throw new TypeError('A vault object is required.');
  if (!file || typeof file !== 'object') throw new TypeError('A file object is required.');

  const registry = registryFor(vault);
  let state = registry.get(file);
  if (!state) {
    state = { tail: Promise.resolve() };
    registry.set(file, state);
  }
  return state;
}
