import { useLayoutEffect, useState, type RefObject } from "react";

/** What moves up and down around something. */
function pageOf(element: HTMLElement): HTMLElement | null {
  let page = element.parentElement;
  while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
  return page;
}
const topIn = (element: HTMLElement, page: HTMLElement) =>
  element.getBoundingClientRect().top - page.getBoundingClientRect().top;

/** Takes to the top something of a page. Only the page moves: `scrollIntoView` moves also what is around it. */
export function showInPage(element: HTMLElement, gap: number): void {
  const page = pageOf(element);
  if (page) page.scrollTop += topIn(element, page) - gap;
}

/** Left under it, so that its edge is seen. */
const FOOT = 16;

/**
 * How high something may be to be seen whole under what is above it in its page: never less than
 * `least`, unless the page itself is shorter.
 */
export function useRoom(ref: RefObject<HTMLElement | null>, least: number, most: number): number {
  const [height, setHeight] = useState(least);
  useLayoutEffect(() => {
    const element = ref.current;
    const page = element && pageOf(element);
    if (!page) return;
    const measure = () => {
      const room = page.clientHeight - topIn(element, page) - page.scrollTop - FOOT;
      const floor = Math.min(least, Math.max(200, page.clientHeight - FOOT));
      setHeight(Math.round(Math.max(floor, Math.min(most, room))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    for (const one of page.children) observer.observe(one);
    return () => observer.disconnect();
  }, [ref, least, most]);
  return height;
}
