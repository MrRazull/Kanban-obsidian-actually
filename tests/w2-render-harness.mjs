import { build } from 'esbuild';
import path from 'node:path';

// A component/VNode harness, not a browser emulator. Production components,
// grouping, filters and feature helpers run; hooks and Obsidian widgets do not.
export async function loadComponents(root = process.env.W2_SOURCE_ROOT || process.cwd()) {
  const hooks = `
    export const memo = fn => fn, Fragment = 'fragment';
    export const useContext = ctx => globalThis.__w2Contexts[ctx.name];
    export const useMemo = fn => fn(), useCallback = fn => fn;
    export const useRef = value => ({current:value}), useEffect = () => {};
    export const useState = initial => { const index=globalThis.__w2UseStateIndex++;
      const value=globalThis.__w2UseStateOverrides?.[index] ?? (typeof initial === 'function' ? initial() : initial);
      return [value,next => globalThis.__w2StateUpdates?.push(typeof next === 'function' ? next(value) : next)]; };`;
  const stubs = {
    'preact/compat': hooks, 'preact/hooks': hooks,
    'preact/jsx-runtime': `export const Fragment='fragment', jsx=(type,props,key)=>({type,props,key}), jsxs=jsx;`,
    'obsidian': `export const moment=()=>({format:()=> '2026-11-17'}); export class Menu {} export class Notice {}`,
    'animated-scroll-to': `export default ()=>{};`,
    'src/dnd/components/Droppable': `export const Droppable='Droppable', StaticDroppable='StaticDroppable'; export const useNestedEntityPath=(index)=>index===undefined?[0,0]:[index];`,
    'src/dnd/components/ScrollContainer': `export const ScrollContainer='ScrollContainer';`,
    'src/dnd/components/SortPlaceholder': `export const SortPlaceholder='SortPlaceholder';`,
    'src/dnd/components/Sortable': `export const Sortable='Sortable',StaticSortable='StaticSortable';`,
    'src/dnd/managers/DragManager': `export const useDragHandle=()=>()=>{}, createHTMLDndHandlers=()=>({});`,
    'src/dnd/components/DragOverlay': `export const useIsAnythingDragging=()=>false;`,
    'src/dnd/components/context': `export const DndManagerContext={name:'DndManagerContext'},ExplicitPathContext={name:'ExplicitPathContext',Provider:'ExplicitPathContextProvider'};`,
    '../dnd/components/Scope': `export const DndScope='DndScope';`,
    '../helpers/boardModifiers': `export const getBoardModifiers=()=>({});`,
    '../parsers/common': `export const frontmatterKey='kanban-plugin';`,
    'src/parsers/common': `export const frontmatterKey='kanban-plugin';`,
    'src/parsers/helpers/inlineMetadata': `
      export {resolveTasksPluginSettings as getTasksPluginSettings} from 'src/helpers/tasksPluginSettings';
      export const getTaskStatusDone=()=> 'x';
      export const toggleTask=(...args)=>globalThis.__w2ToggleTask?.(...args) ?? null;`,
    'src/parsers/helpers/parser': `export const parseLaneTitle=title=>({title});`,
    '../parsers/helpers/parser': `export const removeBlockId=value=>value;`,
    './LaneMenu': `export const ConfirmAction='ConfirmAction', useSettingsMenu=()=>({settingsMenu:{},confirmAction:null,setConfirmAction:()=>{}});`,
    './LaneSettings': `export const LaneSettings='LaneSettings';`,
    './LaneTitle': `export const LaneLimitCounter='LaneLimitCounter',LaneTitle='LaneTitle';`,
    '../Editor/helpers': `export const getDropAction=()=>false;`,
    '../Icon/GripIcon': `export const GripIcon='GripIcon';`,
    '../Icon/Icon': `export const Icon='Icon';`,
    './Icon/Icon': `export const Icon='Icon';`,
    './Lane/LaneForm': `export const LaneForm='LaneForm';`,
    './NamedCardViews': `export const NamedCardViewsBar='NamedCardViewsBar';`,
    './BoardWorkspace': `export const BoardWorkspace='BoardWorkspace';
      export const useBoardWorkspace=()=>globalThis.__w2Workspace || ({isOpen:false,view:'details',agenda:[],agendaCount:0,
        open(){},openDiscussion(){},addSelectedToAgendaAndOpenDiscussion:items=>items.length});`,
    './BoardWorkspace/helpers': `export const getCardTitleParts=title=>({title:title.split(/\\r?\\n/)[0],description:''});`,
    'src/parsers/sourceDocument': `export const readBoardCardMarkdown=()=>null;`,
    '../Item/ItemForm': `export const ItemForm='ItemForm';`,
    './ItemCheckbox': `export const ItemCheckbox='ItemCheckbox';`,
    './ItemContent': `export const ItemContent='ItemContent';`,
    './ItemMenu': `export const useItemMenu=()=>()=>{};`,
    '../Item/DateAndTime': `export const DateAndTime='DateAndTime',RelativeDate='RelativeDate';`,
    '../Item/ItemCheckbox': `export const ItemCheckbox='ItemCheckbox';`,
    '../Item/ItemContent': `export const ItemContent='ItemContent',useDatePickers=()=>({});`,
    '../Item/ItemMenu': `export const useItemMenu=()=>()=>{};`,
    '../Icon/Icon': `export const Icon='Icon';`,
    '../MarkdownRenderer/MarkdownRenderer': `export const MarkdownRenderer='MarkdownRenderer';`,
    './ItemMenuButton': `export const ItemMenuButton='ItemMenuButton';`,
    './MetadataTable': `export const ItemMetadata='ItemMetadata';`,
    './helpers': `export const getItemClassModifiers=()=>[];`,
    './Table/Table': `export const TableView='TableView';`,
  };
  const contextStub = `const ctx=name=>({name,Provider:name+'Provider'});
    export const KanbanContext=ctx('KanbanContext'),SearchContext=ctx('SearchContext'),
    CardFilterContext=ctx('CardFilterContext'),BulkCardSelectionContext=ctx('BulkCardSelectionContext'),
    ExplicitPathContext=ctx('ExplicitPathContext'),SortContext=ctx('SortContext');`;
  const helpersStub = `export const c=s=>'kanban-plugin__'+s, baseClassName='kanban-plugin',useGetDateColorFn=()=>()=>null;
    export const generateInstanceId=()=> 'test-id',useSearchValue=()=>({query:'',lanes:new Set(),items:new Set()});`;
  const sourceRoot = path.resolve(root);
  const source = ['./src/components/Item/Item.tsx', './src/components/Lane/Lane.tsx',
    './src/components/Kanban.tsx','./src/components/Lane/LaneHeader.tsx',
    './src/components/BulkCardSelection.tsx','./src/components/Table/Cells.tsx',
    './src/components/Item/ItemCheckbox.tsx']
    .map(p => `export * from ${JSON.stringify(path.join(sourceRoot,p).replaceAll('\\','/'))};`).join('\n');
  const result = await build({stdin:{contents:source,resolveDir:sourceRoot,loader:'ts'},
    bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',nodePaths:[path.join(process.cwd(),'node_modules')],
    tsconfig:path.join(process.cwd(),'tsconfig.json'),
    plugins:[{name:'view-services',setup(b){
      b.onResolve({filter:/.*/},args=>{
        if (args.path.endsWith('/context') && !args.path.includes('/dnd/')) return {path:'contexts',namespace:'view-test'};
        if (args.path==='../helpers' || args.path==='./helpers' && args.importer.endsWith('Kanban.tsx')) return {path:'component-helpers',namespace:'view-test'};
        if (args.path==='src/lang/helpers') return {path:'translations',namespace:'view-test'};
        if (args.path in stubs) return {path:args.path,namespace:'view-test'};
        if (args.path.startsWith('src/')) return {path:path.join(sourceRoot,args.path+'.ts')};
      });
      b.onLoad({filter:/.*/,namespace:'view-test'},args=>({loader:'js',resolveDir:sourceRoot,contents:
        args.path==='contexts'?contextStub:args.path==='component-helpers'?helpersStub:
        args.path==='translations'?`export const t=s=> s;`:stubs[args.path]}));
    }}]});
  return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
}

export function fixture(settings = {}) {
  globalThis.__w2StateUpdates = [];
  globalThis.__w2UseStateIndex = 0;
  globalThis.__w2UseStateOverrides = undefined;
  const state = {id:'synthetic.md',children:[],data:{settings:{},frontmatter:{},archive:[],errors:[]}};
  const plugin={settings,stateManagers:new Map(),saveSettings:async()=>true};
  const view = {id:'test-view',plugin,emitter:{on(){},off(){}},getWindow:()=>globalThis,
    useViewState:key=>key==='list-collapse'?[]:'board',getCardFilter:()=>({preset:'none'})};
  const stateManager = {file:{path:'synthetic.md'},app:{},useSetting:key=>settings[key],
    getSetting:key=>settings[key],getGlobalSetting:key=>settings[key],state,useState:()=>state,hasError:()=>false};
  globalThis.__w2Workspace=null;
  globalThis.__w2Contexts={KanbanContext:{view,stateManager,boardModifiers:{},workflowUi:settings['board-workflow-ui']===true},
    SearchContext:{query:'',items:new Set(),lanes:new Set()},CardFilterContext:null,
    BulkCardSelectionContext:null,
    DndManagerContext:{dragManager:{emitter:{on(){},off(){}}}}};
  return {state,view,stateManager};
}

export const card = (id,titleRaw='Card') => ({id,data:{titleRaw,title:titleRaw,titleSearch:titleRaw,
  checked:false,checkChar:' ',metadata:{tags:[]}}});
export const lane = (id,children=[]) => ({id,children,data:{title:id}});

export function nodes(tree,predicate) {
  if (tree===null || tree===undefined || typeof tree!=='object') return [];
  if (Array.isArray(tree)) return tree.flatMap(node=>nodes(node,predicate));
  return [...(predicate(tree)?[tree]:[]),...nodes(tree.props?.children,predicate)];
}

export function expand(tree) {
  if (tree===null || tree===undefined || typeof tree==='boolean') return null;
  if (typeof tree!=='object') return tree;
  if (Array.isArray(tree)) return tree.flatMap(node=>{const value=expand(node);return value===null?[]:Array.isArray(value)?value:[value];});
  if (typeof tree.type==='function') return expand(tree.type(tree.props));
  const props=Object.fromEntries(Object.entries(tree.props??{}).filter(([k,v])=>k!=='children'&&k!=='ref'&&typeof v!=='function'&&v!==undefined));
  return {type:tree.type,props,children:expand(tree.props?.children)};
}
