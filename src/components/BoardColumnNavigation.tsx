import { useEffect, useState } from 'preact/compat';
import type { RefObject } from 'preact/compat';
import { t } from 'src/lang/helpers';

import { Icon } from './Icon/Icon';

export interface BoardColumnNavigationProps {
  /** Root containing this board's horizontal ScrollContainer. */
  scrollRootRef: RefObject<HTMLElement | null>;
}

interface NavigationState {
  overflow: boolean;
  firstVisible: number;
  lastVisible: number;
  total: number;
  rtl: boolean;
  canPrevious: boolean;
  canNext: boolean;
}

const LANE_SELECTOR = '.kanban-plugin__lane-wrapper';
const HORIZONTAL_SCROLL_SELECTOR = '.kanban-plugin__scroll-container.kanban-plugin__horizontal';
const EMPTY_NAVIGATION_STATE: NavigationState = {
  overflow: false,
  firstVisible: 0,
  lastVisible: -1,
  total: 0,
  rtl: false,
  canPrevious: false,
  canNext: false,
};

function findScrollContainer(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  if (root.matches(HORIZONTAL_SCROLL_SELECTOR)) return root;
  return root.querySelector<HTMLElement>(HORIZONTAL_SCROLL_SELECTOR);
}

function readNavigationState(container: HTMLElement | null): NavigationState {
  if (!container || container.clientWidth <= 0) return EMPTY_NAVIGATION_STATE;

  const lanes = Array.from(container.querySelectorAll<HTMLElement>(LANE_SELECTOR)).filter(
    (lane) => lane.getBoundingClientRect().width > 0
  );
  const overflows = container.scrollWidth > container.clientWidth + 1;
  if (!overflows || lanes.length === 0) return EMPTY_NAVIGATION_STATE;

  const containerRect = container.getBoundingClientRect();
  const viewportLeft = containerRect.left + container.clientLeft;
  const viewportRight = viewportLeft + container.clientWidth;
  const rtl = container.ownerDocument.defaultView?.getComputedStyle(container).direction === 'rtl';
  const visibleIndexes = lanes
    .map((lane, index) => {
      const rect = lane.getBoundingClientRect();
      return rect.right > viewportLeft + 1 && rect.left < viewportRight - 1 ? index : -1;
    })
    .filter((index) => index >= 0);

  if (visibleIndexes.length === 0) return EMPTY_NAVIGATION_STATE;

  const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
  // Obsidian's Chromium webview uses the negative scrollLeft model for RTL:
  // zero is the inline-start edge and values move toward -max at inline-end.
  const logicalScroll = rtl ? -container.scrollLeft : container.scrollLeft;
  const logicalOffset = Math.min(maxScroll, Math.max(0, logicalScroll));

  return {
    overflow: true,
    firstVisible: visibleIndexes[0],
    lastVisible: visibleIndexes[visibleIndexes.length - 1],
    total: lanes.length,
    rtl,
    canPrevious: logicalOffset > 1,
    canNext: logicalOffset < maxScroll - 1,
  };
}

function hasLaneStructureChange(records: MutationRecord[]): boolean {
  return records.some((record) => {
    if (record.type === 'attributes') {
      const target = record.target;
      return (
        target instanceof HTMLElement &&
        (target.matches(LANE_SELECTOR) || target.classList.contains('kanban-plugin__lane'))
      );
    }

    return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
      (node) =>
        node instanceof HTMLElement &&
        (node.matches(LANE_SELECTOR) || node.querySelector(LANE_SELECTOR) !== null)
    );
  });
}

function sameState(a: NavigationState, b: NavigationState): boolean {
  return (
    a.overflow === b.overflow &&
    a.firstVisible === b.firstVisible &&
    a.lastVisible === b.lastVisible &&
    a.total === b.total &&
    a.rtl === b.rtl &&
    a.canPrevious === b.canPrevious &&
    a.canNext === b.canNext
  );
}

export function BoardColumnNavigation({ scrollRootRef }: BoardColumnNavigationProps) {
  const [navigation, setNavigation] = useState(EMPTY_NAVIGATION_STATE);

  useEffect(() => {
    const root = scrollRootRef.current;
    if (!root) return;

    let scrollContainer = findScrollContainer(root);
    let resizeObserver: ResizeObserver | null = null;
    let rootObserver: MutationObserver | null = null;
    let laneObserver: MutationObserver | null = null;
    let disposed = false;
    const host = root.ownerDocument.defaultView || window;
    let updateFrame: number | undefined;

    const setNavigationFromDom = () => {
      if (disposed) return;

      const nextContainer = findScrollContainer(root);
      if (nextContainer !== scrollContainer) {
        scrollContainer?.removeEventListener('scroll', setNavigationFromDom);
        scrollContainer = nextContainer;
        scrollContainer?.addEventListener('scroll', setNavigationFromDom, { passive: true });
      }

      const next = readNavigationState(scrollContainer);
      setNavigation((current) => (sameState(current, next) ? current : next));
    };

    const observeLanes = () => {
      resizeObserver?.disconnect();
      laneObserver?.disconnect();
      if (!scrollContainer) return;

      if (typeof ResizeObserver !== 'undefined') {
        // Showing navigation itself changes the available height. Do not write
        // layout from the same resize delivery, even when all lanes resize.
        resizeObserver = new ResizeObserver(() => {
          if (disposed || updateFrame !== undefined) return;
          updateFrame = host.requestAnimationFrame(() => {
            updateFrame = undefined;
            setNavigationFromDom();
          });
        });
        resizeObserver.observe(scrollContainer);
        scrollContainer.querySelectorAll<HTMLElement>(LANE_SELECTOR).forEach((lane) => {
          resizeObserver?.observe(lane);
        });
      }

      const content = scrollContainer.firstElementChild;
      if (typeof MutationObserver !== 'undefined' && content instanceof HTMLElement) {
        laneObserver = new MutationObserver((records) => {
          if (hasLaneStructureChange(records)) {
            setNavigationFromDom();
            observeLanes();
          }
        });
        laneObserver.observe(content, {
          childList: true,
          attributes: true,
          attributeFilter: ['class'],
        });
        content.querySelectorAll<HTMLElement>('.kanban-plugin__lane').forEach((lane) => {
          laneObserver?.observe(lane, { attributes: true, attributeFilter: ['class'] });
        });
      }
    };

    scrollContainer?.addEventListener('scroll', setNavigationFromDom, { passive: true });
    observeLanes();

    if (typeof MutationObserver !== 'undefined') {
      rootObserver = new MutationObserver(() => {
        if (findScrollContainer(root) !== scrollContainer) {
          setNavigationFromDom();
          observeLanes();
        }
      });
      rootObserver.observe(root, {
        childList: true,
      });
    }

    window.addEventListener('resize', setNavigationFromDom);
    setNavigationFromDom();

    return () => {
      disposed = true;
      if (updateFrame !== undefined) host.cancelAnimationFrame(updateFrame);
      scrollContainer?.removeEventListener('scroll', setNavigationFromDom);
      rootObserver?.disconnect();
      laneObserver?.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', setNavigationFromDom);
    };
  }, [scrollRootRef]);

  if (!navigation.overflow) return null;

  const moveToAdjacentColumn = (direction: 'previous' | 'next') => {
    const root = scrollRootRef.current;
    const container = findScrollContainer(root);
    if (!container) return;

    const state = readNavigationState(container);
    const canMove = direction === 'previous' ? state.canPrevious : state.canNext;
    if (!canMove) return;

    const lanes = Array.from(container.querySelectorAll<HTMLElement>(LANE_SELECTOR)).filter(
      (lane) => lane.getBoundingClientRect().width > 0
    );
    const containerRect = container.getBoundingClientRect();
    const viewportLeft = containerRect.left + container.clientLeft;
    const viewportRight = viewportLeft + container.clientWidth;
    const edgeIndex = direction === 'previous' ? state.firstVisible : state.lastVisible;
    const edgeLane = lanes[edgeIndex];
    if (!edgeLane) return;

    const edgeRect = edgeLane.getBoundingClientRect();
    const edgeIsClipped = direction === 'previous'
      ? (state.rtl ? edgeRect.right > viewportRight + 0.5 : edgeRect.left < viewportLeft - 0.5)
      : (state.rtl ? edgeRect.left < viewportLeft - 0.5 : edgeRect.right > viewportRight + 0.5);
    const adjacentIndex = direction === 'previous' ? edgeIndex - 1 : edgeIndex + 1;
    const targetLane = lanes[edgeIsClipped ? edgeIndex : adjacentIndex];
    const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
    let left: number;

    if (targetLane) {
      // If the edge lane is only partly visible, align that same lane first.
      // Otherwise align the adjacent lane at inline-start, so the next/previous
      // column can be read in one action even when several columns fit.
      const targetRect = targetLane.getBoundingClientRect();
      left = state.rtl
        ? targetRect.right - viewportRight
        : targetRect.left - viewportLeft;
    } else {
      // There may still be scrollable gutter after the last lane (or before the
      // first). Move to that real boundary rather than leaving a live no-op.
      left = state.rtl
        ? (direction === 'previous' ? maxScroll : -maxScroll)
        : (direction === 'previous' ? -maxScroll : maxScroll);
    }

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    container.scrollBy({
      left,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  };

  const first = navigation.firstVisible + 1;
  const last = navigation.lastVisible + 1;
  const rangeLabel = t('Columns {start}–{end} of {total}')
    .replace('{start}', String(first))
    .replace('{end}', String(last))
    .replace('{total}', String(navigation.total));

  return (
    <div className="kanban-workflow-column-navigation" role="group" aria-label={t('Column navigation')}>
      <button
        type="button"
        className="kanban-workflow-column-navigation-button"
        aria-label={t('Previous columns')}
        title={t('Previous columns')}
        disabled={!navigation.canPrevious}
        onClick={() => moveToAdjacentColumn('previous')}
      >
        <Icon name={navigation.rtl ? 'lucide-chevron-right' : 'lucide-chevron-left'} />
        <span className="kanban-workflow-column-navigation-label">{t('Previous columns')}</span>
      </button>
      <span className="kanban-workflow-column-navigation-range" aria-live="polite">
        {rangeLabel}
      </span>
      <button
        type="button"
        className="kanban-workflow-column-navigation-button"
        aria-label={t('Next columns')}
        title={t('Next columns')}
        disabled={!navigation.canNext}
        onClick={() => moveToAdjacentColumn('next')}
      >
        <span className="kanban-workflow-column-navigation-label">{t('Next columns')}</span>
        <Icon name={navigation.rtl ? 'lucide-chevron-left' : 'lucide-chevron-right'} />
      </button>
    </div>
  );
}
