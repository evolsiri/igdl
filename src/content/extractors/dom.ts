/**
 * DOM ancestor walkers ported from the reference extension's
 * `src/content/utils/dom.ts`. Used by handlers to find the `<article>` or
 * `<section>` that owns the clicked download button.
 */

export function getParentArticleNode(node: HTMLElement | null): HTMLElement | null {
  if (node === null) return null;
  if (node.tagName === "ARTICLE") return node;
  return getParentArticleNode(node.parentElement);
}

export function getParentSectionNode(node: HTMLElement | null): HTMLElement | null {
  if (node === null) return null;
  if (node.tagName === "SECTION") return node;
  return getParentSectionNode(node.parentElement);
}

/** Read the active segment in the story viewer's progress row. An unknown index is -1. */
export function getStoryProgress(button: HTMLElement): { index: number; count: number } {
  const segments = Array.from(button.parentElement?.firstElementChild?.querySelectorAll(":scope > div") ?? []);
  const scales = segments.map(segment => {
    const transform = getComputedStyle(segment.firstElementChild ?? segment).transform;
    return Number(transform.match(/^(?:matrix|scaleX)\(([^,)]+)/)?.[1]);
  });
  const partial = scales.findIndex(scale => scale > 0 && scale < 1);
  if (partial >= 0) return { index: partial, count: segments.length };
  if (scales.length && scales.every(scale => scale === 0 || scale === 1)) {
    const firstEmpty = scales.indexOf(0);
    return { index: firstEmpty < 0 ? scales.length - 1 : firstEmpty, count: scales.length };
  }
  const marked = segments.filter(segment => segment.childElementCount === 1);
  return { index: marked.length === 1 ? segments.indexOf(marked[0]) : -1, count: segments.length };
}
