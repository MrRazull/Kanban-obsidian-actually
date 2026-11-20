const isoDateToken = /\b\d{4}-\d{2}-\d{2}\b/g;
const dateTokenClass = 'kanban-w2-date-token';
const protectedContent = [
  'a', 'code', 'pre', 'script', 'style', 'textarea', 'button', 'select', 'input',
  '[contenteditable]:not([contenteditable="false"])',
  '.markdown-embed', '.' + dateTokenClass,
  '.kanban-plugin__date', '.kanban-plugin__preview-date-wrapper',
  '.kanban-plugin__preview-time-wrapper',
].join(',');

/** Keep displayed ISO dates together without changing Markdown or copied text.
 * Neutral spans also survive cached-preview style switches; only the three new
 * board styles apply nowrap. Links, code and interactive/plugin-owned content
 * retain their original DOM and handlers.
 */
export function wrapRenderedDateTokens(root: HTMLElement, markdown: string) {
  isoDateToken.lastIndex = 0;
  // Most cards have no date. Check their source without allocating DOM text.
  if (!isoDateToken.test(markdown)) return;

  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT, including popout documents */);
  const targets: Text[] = [];
  let node: Node;
  while ((node = walker.nextNode())) {
    isoDateToken.lastIndex = 0;
    if (isoDateToken.test(node.textContent ?? '') && !node.parentElement?.closest(protectedContent)) {
      targets.push(node as Text);
    }
  }

  // Collect first so replacing nodes cannot disturb traversal or wrap twice.
  for (const text of targets) {
    const value = text.data;
    const fragment = doc.createDocumentFragment();
    let offset = 0;
    let match: RegExpExecArray;
    isoDateToken.lastIndex = 0;
    while ((match = isoDateToken.exec(value))) {
      if (match.index > offset) fragment.append(doc.createTextNode(value.slice(offset, match.index)));
      const token = doc.createElement('span');
      token.className = dateTokenClass;
      token.textContent = match[0];
      fragment.append(token);
      offset = match.index + match[0].length;
    }
    if (offset < value.length) fragment.append(doc.createTextNode(value.slice(offset)));
    text.replaceWith(fragment);
  }
}
