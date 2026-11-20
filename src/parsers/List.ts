import { isPlainObject } from 'is-plain-object';
import { TFile } from 'obsidian';
import { getAPI } from 'obsidian-dataview';
import { StateManager } from 'src/StateManager';
import { Board, Item } from 'src/components/types';

import { diff, diffApply } from '../helpers/patch';
import { BaseFormat } from './common';
import {
  astToUnhydratedBoard,
  boardToMd,
  newItem,
  reparseBoard,
  updateItemContent,
} from './formats/list';
import { hydrateBoard, hydratePostOp } from './helpers/hydrateBoard';
import { parseMarkdown } from './parseMarkdown';
import { attachBoardSource, mergeBoardText, sourceBoardToMd } from './sourceDocument';
import { reconcileStableBoardIds } from './helpers/stableBoardIds';
import { t } from 'src/lang/helpers';

const generatedKeys: Array<string | number> = [
  'date',
  'time',
  'titleSearch',
  'titleSearchRaw',
  'file',
];

export class ListFormat implements BaseFormat {
  stateManager: StateManager;

  constructor(stateManager: StateManager) {
    this.stateManager = stateManager;
  }

  newItem(content: string, checkChar: string, forceEdit?: boolean) {
    return newItem(this.stateManager, content, checkChar, forceEdit);
  }

  updateItemContent(item: Item, content: string) {
    return updateItemContent(this.stateManager, item, content);
  }

  boardToMd(board: Board) {
    return sourceBoardToMd(board) ?? boardToMd(board);
  }

  applyBoardChange(currentMarkdown: string, baseBoard: Board, desiredBoard: Board) {
    try {
      return mergeBoardText(this.boardToMd(baseBoard), this.boardToMd(desiredBoard), currentMarkdown);
    } catch (error) {
      return { ok: false as const, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  mdToBoard(md: string) {
    const { ast, settings, frontmatter } = parseMarkdown(this.stateManager, md);
    const parsedBoard = astToUnhydratedBoard(this.stateManager, settings, frontmatter, ast, md);
    const { state } = this.stateManager;
    const newBoard = state ? reconcileStableBoardIds(state, parsedBoard) : parsedBoard;
    const dv = getAPI();

    if (!this.stateManager.hasError() && state) {
      const ops = diff(
        state,
        newBoard,
        (path) => {
          return generatedKeys.includes(path.last());
        },
        (val: any) => {
          if (!val) return String(val);
          if (val instanceof TFile) return val.path;
          if (isPlainObject(val) || Array.isArray(val)) return String(val);
          if (dv && !dv.value.isObject(val)) return dv.value.toString(val);
          return String(val);
        }
      );

      const patchedBoard = diffApply(state, ops) as Board;

      return attachBoardSource(hydratePostOp(this.stateManager, patchedBoard, ops), ast, md, t('Archive'), t('Complete'));
    }

    return attachBoardSource(hydrateBoard(this.stateManager, newBoard), ast, md, t('Archive'), t('Complete'));
  }

  reparseBoard() {
    return reparseBoard(this.stateManager, this.stateManager.state);
  }
}
