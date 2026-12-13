import update from 'immutability-helper';
import { Content, List, Parent, Root } from 'mdast';
import { ListItem } from 'mdast-util-from-markdown/lib';
import { toString } from 'mdast-util-to-string';
import { stringifyYaml } from 'obsidian';
import { KanbanSettings } from 'src/Settings';
import { StateManager } from 'src/StateManager';
import { generateInstanceId } from 'src/components/helpers';
import {
  Board,
  BoardTemplate,
  Item,
  ItemData,
  ItemTemplate,
  Lane,
  LaneTemplate,
} from 'src/components/types';
import { bindingData, bindingRef, itemBinding } from '../../features/taskBindingRef';
import { laneTitleWithMaxItems } from 'src/helpers';
import { findCardSourceMarker, removeCardSourceMetadata } from 'src/helpers/cardSource';
import { defaultSort } from 'src/helpers/util';
import { t } from 'src/lang/helpers';
import { visit } from 'unist-util-visit';

import { archiveString, completeString, settingsToCodeblock } from '../common';
import { DateNode, FileNode, TimeNode, ValueNode } from '../extensions/types';
import {
  ContentBoundary,
  getNextOfType,
  getNodeContentBoundary,
  getPrevSibling,
  getStringFromBoundary,
} from '../helpers/ast';
import { hydrateItem, preprocessTitle } from '../helpers/hydrateBoard';
import { extractInlineFields, taskFields } from '../helpers/inlineMetadata';
import {
  addBlockId,
  dedentNewLines,
  executeDeletion,
  findCaptureBlockSuffix,
  indentNewLines,
  markRangeForDeletion,
  parseLaneTitle,
  removeBlockId,
  replaceBrs,
  replaceNewLines,
} from '../helpers/parser';
import { parseFragment } from '../parseMarkdown';

interface TaskItem extends ListItem {
  checkChar?: string;
}

const protectedMetadataNodes = new Set([
  'inlineCode', 'code', 'link', 'linkReference', 'image', 'imageReference',
  'wikilink', 'embedWikilink', 'embedLink', 'dateLink', 'html',
]);

function protectedTaskRanges(stateManager: StateManager, title: string) {
  const ranges: { start: number; end: number }[] = [];
  if (!/[[`<]/.test(title)) return ranges;
  visit(parseFragment(stateManager, title), (node) => protectedMetadataNodes.has(node.type), (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined && start < end) ranges.push({ start, end });
  });
  return ranges;
}

const searchNodeTypes = new Set(['text', 'wikilink', 'embedWikilink', 'image', 'inlineCode', 'code']);

export function listItemToItemData(stateManager: StateManager, md: string, item: TaskItem) {
  const moveTags = stateManager.getSetting('move-tags');
  const moveDates = stateManager.getSetting('move-dates');

  const startNode = item.children.first();
  const endNode = item.children.last();

  const firstBoundary = startNode.type === 'paragraph' ? getNodeContentBoundary(startNode) : null;
  const start = firstBoundary ? firstBoundary.start : startNode.position.start.offset;
  const end = endNode.type !== 'paragraph' ? endNode.position.end.offset :
    (startNode === endNode ? firstBoundary : getNodeContentBoundary(endNode)).end;
  const itemBoundary: ContentBoundary = { start, end };

  // Reject checkboxes and other plain list entries without slicing a second
  // copy of the title. Validate the entire source of a possible reference.
  if (item.checked == null && startNode === endNode && startNode.type === 'paragraph' &&
      md.startsWith('[kanban-task:: [[', start)) {
    const raw = md.slice(item.position.start.offset, item.position.end.offset);
    const marker = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+(\[kanban-task:: .+\])[ \t]*$/.exec(raw);
    const ref = marker && bindingRef(marker[1]);
    if (ref) return bindingData(ref);
  }

  let itemContent = getStringFromBoundary(md, itemBoundary);
  const captureAnchor = findCaptureBlockSuffix(itemContent);
  if (captureAnchor) itemContent = itemContent.slice(0, captureAnchor.start);
  const cardSourceMarker = findCardSourceMarker(itemContent, true);
  const isCardSourceNode = (node: any) => {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (!cardSourceMarker || start === undefined || end === undefined) return false;

    const markerStart = itemBoundary.start + cardSourceMarker.start;
    const markerEnd = itemBoundary.start + cardSourceMarker.end;
    return start >= markerStart && end <= markerEnd && end > start;
  };

  // Handle empty task
  if (itemContent === '[' + (item.checked ? item.checkChar : ' ') + ']') {
    itemContent = '';
  }

  let title = itemContent;
  let titleSearch = '';

  // Collect search text and metadata in the same source-order traversal.
  const itemData: ItemData = {
    titleRaw: removeBlockId(dedentNewLines(replaceBrs(itemContent))),
    blockId: captureAnchor?.blockId,
    title: '',
    titleSearch: '',
    titleSearchRaw: '',
    metadata: {
      dateStr: undefined,
      date: undefined,
      time: undefined,
      timeStr: undefined,
      tags: [],
      fileAccessor: undefined,
      file: undefined,
      fileMetadata: undefined,
      fileMetadataOrder: undefined,
    },
    checked: item.checked,
    checkChar: item.checked ? item.checkChar || ' ' : ' ',
  };

  const firstItemLine = item.position?.start.line;
  let primaryBlockId: string | undefined;
  visit(
    item,
    (node) => node.type !== 'paragraph' && (!cardSourceMarker || !isCardSourceNode(node)),
    (node, i, parent) => {
      const genericNode = node as ValueNode;
      if (searchNodeTypes.has(node.type)) {
        const content = node as { value?: string; alt?: string };
        titleSearch += content.value || content.alt || '';
      }

      if (genericNode.type === 'blockid') {
        if (captureAnchor) return true;
        if (firstItemLine !== undefined && genericNode.position?.start.line === firstItemLine) {
          primaryBlockId = genericNode.value;
        }
        itemData.blockId = primaryBlockId ?? genericNode.value;
        return true;
      }

      if (
        genericNode.type === 'hashtag' &&
        !(parent.children.first() as any)?.value?.startsWith('```')
      ) {
        if (!itemData.metadata.tags) {
          itemData.metadata.tags = [];
        }

        titleSearch += ' #' + genericNode.value;
        itemData.metadata.tags.push('#' + genericNode.value);

        if (moveTags) {
          title = markRangeForDeletion(title, {
            start: node.position.start.offset - itemBoundary.start,
            end: node.position.end.offset - itemBoundary.start,
          });
        }
        return true;
      }

      if (genericNode.type === 'date' || genericNode.type === 'dateLink') {
        itemData.metadata.dateStr = (genericNode as DateNode).date;

        if (moveDates) {
          title = markRangeForDeletion(title, {
            start: node.position.start.offset - itemBoundary.start,
            end: node.position.end.offset - itemBoundary.start,
          });
        }
        return true;
      }

      if (genericNode.type === 'time') {
        itemData.metadata.timeStr = (genericNode as TimeNode).time;
        if (moveDates) {
          title = markRangeForDeletion(title, {
            start: node.position.start.offset - itemBoundary.start,
            end: node.position.end.offset - itemBoundary.start,
          });
        }
        return true;
      }

      if (genericNode.type === 'embedWikilink') {
        itemData.metadata.fileAccessor = (genericNode as FileNode).fileAccessor;
        return true;
      }

      if (genericNode.type === 'wikilink') {
        itemData.metadata.fileAccessor = (genericNode as FileNode).fileAccessor;
        itemData.metadata.fileMetadata = (genericNode as FileNode).fileMetadata;
        itemData.metadata.fileMetadataOrder = (genericNode as FileNode).fileMetadataOrder;
        return true;
      }

      if (genericNode.type === 'link' && (genericNode as FileNode).fileAccessor) {
        itemData.metadata.fileAccessor = (genericNode as FileNode).fileAccessor;
        itemData.metadata.fileMetadata = (genericNode as FileNode).fileMetadata;
        itemData.metadata.fileMetadataOrder = (genericNode as FileNode).fileMetadataOrder;
        return true;
      }

      if (genericNode.type === 'embedLink') {
        itemData.metadata.fileAccessor = (genericNode as FileNode).fileAccessor;
        return true;
      }
    }
  );

  itemData.titleSearch = itemData.titleSearchRaw = titleSearch;
  itemData.title = preprocessTitle(
    stateManager,
    removeCardSourceMetadata(dedentNewLines(executeDeletion(title)))
  );

  const firstLineEnd = itemData.title.indexOf('\n');
  const workflowUi = stateManager.getSetting('board-workflow-ui') === true;
  const inlineFields = extractInlineFields(
    itemData.title, true, workflowUi ? protectedTaskRanges(stateManager, itemData.title) : []
  );

  if (inlineFields?.length) {
    const inlineMetadata = (itemData.metadata.inlineMetadata = inlineFields.reduce((acc, curr) => {
      if (!taskFields.has(curr.key)) acc.push(curr);
      else if (firstLineEnd <= 0 || curr.end <= firstLineEnd) acc.push(curr);

      return acc;
    }, []));

    const moveTaskData = workflowUi || stateManager.getSetting('move-task-metadata');
    const moveMetadata = stateManager.getSetting('inline-metadata-position') !== 'body';

    if (moveTaskData || moveMetadata) {
      let title = itemData.title;
      for (const item of [...inlineMetadata].reverse()) {
        const isTask = taskFields.has(item.key);

        if (isTask && !moveTaskData) continue;
        if (!isTask && !moveMetadata) continue;

        title = title.slice(0, item.start) + title.slice(item.end);
      }

      itemData.title = title;
    }
  }

  itemData.metadata.tags?.sort(defaultSort);

  return itemData;
}

function isArchiveLane(child: Content, children: Content[], currentIndex: number) {
  if (child.type !== 'heading' || toString(child, { includeImageAlt: false }) !== t('Archive')) {
    return false;
  }

  const prev = getPrevSibling(children, currentIndex);

  return prev && prev.type === 'thematicBreak';
}

export function astToUnhydratedBoard(
  stateManager: StateManager,
  settings: KanbanSettings,
  frontmatter: Record<string, any>,
  root: Root,
  md: string
): Board {
  const lanes: Lane[] = [];
  const archive: Item[] = [];
  const footerStart = /^%% kanban:[ \t]*settings\b/m.exec(md)?.index ?? md.length;
  root.children.forEach((child, index) => {
    // Text after a settings block belongs to the note, never to a new lane.
    if (child.position.start.offset >= footerStart) return;
    if (child.type === 'heading') {
      const isArchive = isArchiveLane(child, root.children, index);
      const headingBoundary = getNodeContentBoundary(child as Parent);
      const title = getStringFromBoundary(md, headingBoundary);

      let shouldMarkItemsComplete = false;

      const list = getNextOfType(root.children, index, 'list', (child) => {
        if (child.type === 'heading') return false;

        if (child.type === 'paragraph') {
          const childStr = toString(child);

          if (childStr.startsWith('%% kanban:settings')) {
            return false;
          }

          if (childStr === t('Complete')) {
            shouldMarkItemsComplete = true;
            return true;
          }
        }

        return true;
      });

      if (isArchive) {
        archive.push(
          ...((list as List)?.children || []).map((listItem) => {
            return {
              ...ItemTemplate,
              id: generateInstanceId(),
              data: listItemToItemData(stateManager, md, listItem),
            };
          })
        );

        return;
      }

      if (!list) {
        lanes.push({
          ...LaneTemplate,
          children: [],
          id: generateInstanceId(),
          data: {
            ...parseLaneTitle(title),
            shouldMarkItemsComplete,
          },
        });
      } else {
        lanes.push({
          ...LaneTemplate,
          children: (list as List).children.map((listItem) => {
            const data = listItemToItemData(stateManager, md, listItem);
            return {
              ...ItemTemplate,
              id: generateInstanceId(),
              data,
            };
          }),
          id: generateInstanceId(),
          data: {
            ...parseLaneTitle(title),
            shouldMarkItemsComplete,
          },
        });
      }
    }
  });

  return {
    ...BoardTemplate,
    id: stateManager.file.path,
    children: lanes,
    data: {
      settings,
      frontmatter,
      archive,
      isSearching: false,
      errors: [],
    },
  };
}

export function updateItemContent(stateManager: StateManager, oldItem: Item, newContent: string) {
  if (itemBinding(oldItem)) {
    const ref = bindingRef(newContent);
    // Generic edits (including an archive timestamp) cannot change a reference
    // into an independent task. Editing task text belongs to the source file.
    return ref && newContent !== oldItem.data.titleRaw
      ? { ...oldItem, data: bindingData(ref) }
      : oldItem;
  }
  const md = `- [${oldItem.data.checkChar}] ${addBlockId(indentNewLines(newContent), oldItem)}`;

  const ast = parseFragment(stateManager, md);
  const itemData = listItemToItemData(stateManager, md, (ast.children[0] as List).children[0]);
  const newItem = update(oldItem, {
    data: {
      $set: itemData,
    },
  });

  try {
    hydrateItem(stateManager, newItem);
  } catch (e) {
    console.error(e);
  }

  return newItem;
}

export function newItem(
  stateManager: StateManager,
  newContent: string,
  checkChar: string,
  forceEdit?: boolean
) {
  const md = `- [${checkChar}] ${indentNewLines(newContent)}`;
  const ast = parseFragment(stateManager, md);
  const itemData = listItemToItemData(stateManager, md, (ast.children[0] as List).children[0]);

  itemData.forceEditMode = !!forceEdit;

  const newItem: Item = {
    ...ItemTemplate,
    id: generateInstanceId(),
    data: itemData,
  };

  try {
    hydrateItem(stateManager, newItem);
  } catch (e) {
    console.error(e);
  }

  return newItem;
}

export function reparseBoard(stateManager: StateManager, board: Board) {
  try {
    return update(board, {
      children: {
        $set: board.children.map((lane) => {
          return update(lane, {
            children: {
              $set: lane.children.map((item) => {
                return updateItemContent(stateManager, item, item.data.titleRaw);
              }),
            },
          });
        }),
      },
    });
  } catch (e) {
    stateManager.setError(e);
    throw e;
  }
}

function itemToMd(item: Item) {
  if (itemBinding(item)) return '- ' + item.data.titleRaw;
  if (item.data.taskBinding) throw new Error('Invalid Kanban task reference');
  return `- [${item.data.checkChar}] ${addBlockId(indentNewLines(item.data.titleRaw), item)}`;
}

function laneToMd(lane: Lane) {
  const lines: string[] = [];

  lines.push(`## ${replaceNewLines(laneTitleWithMaxItems(lane.data.title, lane.data.maxItems))}`);

  lines.push('');

  if (lane.data.shouldMarkItemsComplete) {
    lines.push(completeString);
  }

  lane.children.forEach((item) => {
    lines.push(itemToMd(item));
  });

  lines.push('');
  lines.push('');
  lines.push('');

  return lines.join('\n');
}

function archiveToMd(archive: Item[]) {
  if (archive.length) {
    const lines: string[] = [archiveString, '', `## ${t('Archive')}`, ''];

    archive.forEach((item) => {
      lines.push(itemToMd(item));
    });

    return lines.join('\n');
  }

  return '';
}

export function boardToMd(board: Board) {
  const lanes = board.children.reduce((md, lane) => {
    return md + laneToMd(lane);
  }, '');

  const frontmatter = ['---', '', stringifyYaml(board.data.frontmatter), '---', '', ''].join('\n');

  return frontmatter + lanes + archiveToMd(board.data.archive) + settingsToCodeblock(board);
}
