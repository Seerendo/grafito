/** Takes to the top something of a page. Only the page moves: `scrollIntoView` moves also what is around it. */
export function showInPage(element: HTMLElement, gap: number): void {
  let page = element.parentElement;
  while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
  if (page)
    page.scrollTop += element.getBoundingClientRect().top - page.getBoundingClientRect().top - gap;
}
