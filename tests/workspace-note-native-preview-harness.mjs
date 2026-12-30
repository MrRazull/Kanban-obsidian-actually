import { build } from 'esbuild';
import path from 'node:path';

const hookRuntime = `
  const hooks = () => globalThis.__workspaceNoteHooks;
  export const useContext = context => globalThis.__workspaceNoteContexts[context.name];
  export const useMemo = fn => fn();
  export const useRef = initial => hooks().useRef(initial);
  export const useState = initial => hooks().useState(initial);
  export const useEffect = (effect, dependencies) => hooks().useEffect(effect, dependencies);
`;

const stubs = {
  'preact/compat': hookRuntime,
  'preact/jsx-runtime': `
    export const Fragment = 'fragment';
    export const jsx = (type, props, key) => ({ type, props, key });
    export const jsxs = jsx;
  `,
  obsidian: `
    export class MarkdownRenderChild {
      constructor(container) {
        this.container = container;
        this.events = [];
        this.cleanups = [];
        this.unloaded = false;
        globalThis.__workspaceNoteChildren.push(this);
      }
      registerDomEvent(target, type, callback, options) {
        this.events.push({ target, type, callback, options });
      }
      register(cleanup) { this.cleanups.push(cleanup); }
      unload() {
        if (this.unloaded) return;
        this.unloaded = true;
        for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
      }
    }
    export const MarkdownRenderer = {
      render(...args) { return globalThis.__workspaceNoteMarkdownRender(...args); }
    };
  `,
  '../../helpers/workspaceNotes': `
    export const assertNativeMarkdownViewsMatch = app => {
      if (app.unsavedNative) throw Object.assign(new Error('native editor'), { code: 'native-editor' });
    };
    export const workspaceNoteText = value => typeof value === 'string'
      ? value.replace(/^\\uFEFF/, '').replace(/\\r\\n?/g, '\\n') : value?.markdown ?? '';
    export const readWorkspaceNote = async (app, file) => {
      const path = file.path;
      const markdown = await app.vault.read(file);
      if (app.vault.getAbstractFileByPath(path) !== file || file.path !== path) throw new Error('stale note');
      return { file, path, markdown };
    };
  `,
  './PastMeetingAction': `export const PastMeetingAction = 'PastMeetingAction';`,
  '../../lang/helpers': `export const t = value => value;`,
  '../context': `export const KanbanContext = { name: 'KanbanContext' };`,
  '../Icon/Icon': `export const Icon = 'Icon';`,
};

export async function loadBoardNoteEditor(root = process.cwd()) {
  const sourceRoot = path.resolve(root);
  const result = await build({
    entryPoints: [path.join(sourceRoot, 'src/components/BoardWorkspace/BoardNoteEditor.tsx')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    tsconfig: path.join(sourceRoot, 'tsconfig.json'),
    plugins: [{
      name: 'workspace-note-preview-test-stubs',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => {
          if (args.path.endsWith('BoardNoteLiveEditor')) {
            return { path: 'BoardNoteLiveEditor', namespace: 'workspace-note-preview-test' };
          }
          if (Object.hasOwn(stubs, args.path)) {
            return { path: args.path, namespace: 'workspace-note-preview-test' };
          }
          return undefined;
        });
        builder.onLoad({ filter: /.*/, namespace: 'workspace-note-preview-test' }, args => ({
          contents: args.path === 'BoardNoteLiveEditor'
            ? `export const BoardNoteLiveEditor = 'BoardNoteLiveEditor';`
            : stubs[args.path],
          loader: 'js',
        }));
      },
    }],
  });

  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

export class HookHarness {
  constructor(stateOverrides = []) {
    this.refs = [];
    this.stateOverrides = stateOverrides;
    this.stateUpdates = [];
    this.effects = [];
    this.nextEffects = [];
    this.beginRender();
  }

  beginRender() {
    this.refIndex = 0;
    this.stateIndex = 0;
    this.effectIndex = 0;
    this.nextEffects = [];
  }

  useRef(initial) {
    const index = this.refIndex++;
    if (!this.refs[index]) this.refs[index] = { current: initial };
    return this.refs[index];
  }

  useState(initial) {
    const index = this.stateIndex++;
    const value = index < this.stateOverrides.length
      ? this.stateOverrides[index]
      : (typeof initial === 'function' ? initial() : initial);
    return [value, next => {
      this.stateUpdates.push(typeof next === 'function' ? next(value) : next);
    }];
  }

  useEffect(effect, dependencies) {
    const index = this.effectIndex++;
    this.nextEffects[index] = { effect, dependencies };
  }

  commitEffects() {
    this.nextEffects.forEach((next, index) => {
      const previous = this.effects[index];
      const unchanged = previous && next.dependencies && previous.dependencies &&
        next.dependencies.length === previous.dependencies.length &&
        next.dependencies.every((value, i) => Object.is(value, previous.dependencies[i]));
      if (unchanged) return;

      previous?.cleanup?.();
      const cleanup = next.effect();
      this.effects[index] = { ...next, cleanup };
    });
  }

  unmount() {
    this.effects.forEach(effect => effect?.cleanup?.());
    this.effects = [];
  }
}

export function findNodes(tree, predicate) {
  if (tree === null || tree === undefined || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(node => findNodes(node, predicate));
  return [
    ...(predicate(tree) ? [tree] : []),
    ...findNodes(tree.props?.children, predicate),
  ];
}

export function installFakePreviewDom() {
  const observers = [];

  class FakeNode {
    constructor() {
      this.nodeType = 3;
      this.parentElement = null;
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName = 'div', ownerDocument = globalThis.__workspaceNoteDocument) {
      super();
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.className = '';
      this.children = [];
      this.attributes = new Map();
      this.events = new Map();
      this.replacements = 0;
    }

    matches(selector) {
      return selector.split(',').some(part => {
        const [, tag, cls, attr] = part.trim().match(/^(\w+)?(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/) ?? [];
        return Boolean(tag || cls || attr) && (!tag || this.tagName === tag.toUpperCase()) &&
          (!cls || this.className.split(/\s+/).includes(cls)) && (!attr || this.hasAttribute(attr));
      });
    }

    contains(candidate) {
      for (let element = candidate; element; element = element.parentElement) {
        if (element === this) return true;
      }
      return false;
    }

    querySelector(selector) {
      const direct = ':scope > ';
      return selector.startsWith(direct)
        ? this.children.find(child => child.matches?.(selector.slice(direct.length))) ?? null
        : this.querySelectorAll(selector)[0] ?? null;
    }

    closest(selector) {
      for (let element = this; element; element = element.parentElement) {
        if (element.matches(selector)) return element;
      }
      return null;
    }

    querySelectorAll(selector) {
      const matches = [];
      const visit = node => {
        for (const child of node.children ?? []) {
          if (child instanceof FakeElement && child.matches(selector)) matches.push(child);
          visit(child);
        }
      };
      visit(this);
      return matches;
    }

    replaceChildren(...children) {
      this.replacements++;
      this.children.forEach(child => { child.parentElement = null; });
      this.children = children;
      this.children.forEach(child => { child.parentElement = this; });
    }

    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      return child;
    }

    append(child) { this.appendChild(child); }
    prepend(child) { this.children.unshift(child); child.parentElement = this; }

    addEventListener(type, handler) { this.events.set(type, handler); }
    removeEventListener(type, handler) {
      if (this.events.get(type) === handler) this.events.delete(type);
    }
    dispatchEvent(event) { this.events.get(event.type)?.(event); }

    removeChild(child) {
      this.children = this.children.filter(value => value !== child);
      child.parentElement = null;
    }

    remove() {
      this.parentElement?.removeChild(this);
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    hasAttribute(name) { return this.attributes.has(name); }
  }

  class FakeInputElement extends FakeElement {
    constructor(className, ownerDocument) {
      super('input', ownerDocument);
      this.className = className;
      this.type = 'checkbox';
      this.disabled = false;
    }
  }

  class FakeDocumentFragment extends FakeNode {
    constructor(children = []) {
      super();
      this.nodeType = 11;
      this.children = children;
    }

    querySelectorAll(selector) {
      return this.children.flatMap(child => [
        ...(child instanceof FakeElement && child.matches(selector) ? [child] : []),
        ...child.querySelectorAll?.(selector) ?? [],
      ]);
    }
  }

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      observers.push(this);
    }

    observe(target, options) {
      this.target = target;
      this.options = options;
    }

    disconnect() {
      this.disconnected = true;
    }
  }

  const document = {
    defaultView: { MutationObserver: FakeMutationObserver, CustomEvent: Event },
    createElement(tagName) { return new FakeElement(tagName, this); },
  };
  globalThis.__workspaceNoteDocument = document;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeNode;
  globalThis.HTMLInputElement = FakeInputElement;
  globalThis.DocumentFragment = FakeDocumentFragment;
  globalThis.__workspaceNoteObservers = observers;

  return { document, FakeElement, FakeInputElement, FakeDocumentFragment, observers };
}

export function createView() {
  return {
    app: { id: 'test-app' },
    children: [],
    addChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      this.children = this.children.filter(value => value !== child);
      child.unload();
      return child;
    },
  };
}
