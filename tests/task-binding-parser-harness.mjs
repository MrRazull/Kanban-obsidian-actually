import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// Real ListFormat, Markdown extensions, source writer, diff and reconciliation.
// Stub the host boundary, not the parser, including Obsidian's Array helpers.
const host = {
  obsidian:
    'export class TFile {}; export {default as moment} from "moment"; export const parseYaml=()=>({"kanban-plugin":"board"}); export const stringifyYaml=()=>"kanban-plugin: board\\n";',
  'obsidian-dataview': 'export const getAPI=()=>null;',
  'src/Settings': 'export const settingKeyLookup=new Set();',
  'src/components/helpers':
    'let id=0; export const generateInstanceId=()=>"id-"+(++id), c=s=>s, getDateColorFn=()=>()=>{}, escapeRegExpStr=s=>s;',
  'src/components/Item/MetadataTable': 'export const anyToString=String;',
  'src/helpers': 'export const laneTitleWithMaxItems=(title)=>title;',
  'src/helpers/renderMarkdown': 'export const getNormalizedPath=text=>({root:text.split("#")[0]});',
  'src/lang/helpers': 'export const t=s=>s;',
};
export async function loadParser(root = process.cwd()) {
  const hasBindings = existsSync(join(root, 'src/features/taskBindingRef.ts'));
  const entry = [
    "export {ListFormat} from './src/parsers/List';",
    "export {boardToMd} from './src/parsers/formats/list';",
    "export {readBoardCardMarkdown} from './src/parsers/sourceDocument';",
    "export {CardIndex} from './src/features/cardIndex';",
    "export {analysisCards,withCurrentStatuses} from './src/features/boardAnalysis';",
    hasBindings ? "export * from './src/features/taskBindingRef';" : '',
    hasBindings ? "export * from './src/features/taskBindingIndex';" : '',
    hasBindings ? "export * from './src/features/taskBindingSource';" : '',
  ];
  const bundled = await build({
    absWorkingDir: root,
    stdin: { contents: entry.join('\n'), resolveDir: root, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    plugins: [
      {
        name: 'binding-host',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) =>
            Object.hasOwn(host, args.path) ? { path: args.path, namespace: 'host' } : undefined
          );
          b.onLoad({ filter: /.*/, namespace: 'host' }, ({ path }) => ({
            contents: host[path],
            resolveDir: root,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', bundled.outputFiles[0].text)(
    mod,
    mod.exports,
    createRequire(import.meta.url)
  );
  const { ListFormat } = mod.exports;
  function setup() {
    const app = {
      metadataCache: { getFirstLinkpathDest: () => null },
      vault: { getConfig: () => false },
      plugins: { enabledPlugins: new Set(['dataview']), plugins: {} },
    };
    globalThis.app = app;
    const settings = {
      'date-trigger': '@',
      'date-format': 'YYYY-MM-DD',
      'date-display-format': 'YYYY-MM-DD',
      'time-format': 'HH:mm',
      'time-trigger': '@@',
      'metadata-keys': [],
      'board-workflow-ui': true,
      'inline-metadata-position': 'footer',
    };
    const manager = {
      app,
      file: { path: 'Доска.md' },
      getSetting: (k) => settings[k],
      compileSettings() {},
      hasError: () => false,
      setError: (e) => {
        throw e;
      },
    };
    manager.parser = new ListFormat(manager);
    return manager;
  }

  for (const [method, fn] of Object.entries({
    first() {
      return this[0];
    },
    last() {
      return this.at(-1);
    },
  })) {
    if (!Array.prototype[method])
      Object.defineProperty(Array.prototype, method, { value: fn, configurable: true });
  }

  return { ...mod.exports, setup, sourceBundle: bundled.outputFiles[0].contents };
}
