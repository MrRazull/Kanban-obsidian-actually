import { t } from '../../lang/helpers';

const QUERY = '.plugin-tasks-query-result';
const FENCE = '.block-language-tasks';
const SURFACE = `${FENCE}, ${QUERY}`;
const SOURCE_ROW = '.plugin-tasks-list-item';
const SOURCE_MARKER = 'data-tasks-open-source';
const LABEL = 'data-workspace-tasks-readonly';
const OPEN_SOURCE = 'data-workspace-tasks-open-source';

/** Annotate Tasks results without touching editable inline Markdown tasks. */
export function decorateWorkspaceTasksPreview(root: HTMLElement): () => void {
  const { ownerDocument } = root;
  const window = ownerDocument.defaultView;
  if (!window) return () => {};

  const decorateSurface = (surface: Element) => {
    const isFence = surface.matches(FENCE);
    if ((!isFence && surface.parentElement?.closest(SURFACE)) ||
        surface.querySelector(`:scope > [${LABEL}]`)) return;
    const label = ownerDocument.createElement(isFence ? 'small' : 'li');
    if (!isFence) label.setAttribute('role', 'presentation');
    label.setAttribute(LABEL, '');
    label.textContent = t('Read only');
    surface.prepend(label);
  };

  const decorateRow = (row: Element) => {
    if (!row.closest(QUERY)) return;
    const currentButton = row.querySelector(`:scope > [${OPEN_SOURCE}]`);
    if (!row.hasAttribute(SOURCE_MARKER)) {
      currentButton?.remove();
    } else if (!currentButton) {
      const button = ownerDocument.createElement('button');
      button.type = 'button';
      button.contentEditable = 'false';
      button.setAttribute(OPEN_SOURCE, '');
      button.textContent = t('Open task in note');
      row.append(button);
    }
  };

  const decorate = (element: Element) => {
    if (!root.contains(element)) return;
    if (element.matches(SURFACE)) decorateSurface(element);
    else if (element.matches(SOURCE_ROW)) decorateRow(element);
  };
  const candidates = `${SURFACE}, ${SOURCE_ROW}`;

  const observer = new window.MutationObserver((records) => {
    const changed = new Set<Element>();
    for (const record of records) {
      if (record.target?.nodeType === 1) changed.add(record.target as Element);
      for (const node of Array.from(record.addedNodes)) {
        if (node.nodeType !== 1) continue;
        const element = node as Element;
        changed.add(element);
        element.querySelectorAll(candidates).forEach((candidate) => changed.add(candidate));
      }
    }
    changed.forEach(decorate);
  });

  const openSource = (event: MouseEvent) => {
    const target = event.target as Element | null;
    const button = target?.closest?.(`button[${OPEN_SOURCE}]`);
    const row = button?.parentElement;
    if (!row?.matches(`${SOURCE_ROW}[${SOURCE_MARKER}]`) || !row.closest(QUERY)) return;
    event.preventDefault();
    event.stopPropagation();
    row.dispatchEvent(new window.CustomEvent('tasks:open-source'));
  };

  root.addEventListener('click', openSource, true);
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: [SOURCE_MARKER] });
  root.querySelectorAll(candidates).forEach(decorate);

  return () => {
    observer.disconnect();
    root.removeEventListener('click', openSource, true);
    for (const added of Array.from(root.querySelectorAll(`[${LABEL}], [${OPEN_SOURCE}]`))) added.remove();
  };
}
