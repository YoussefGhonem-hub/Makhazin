/**
 * Exit motion for overlays: the CDK removes a pane at once, so the element first gets `is-leaving`
 * (styles/_overlays.scss runs the exit animation) and is removed when the token's time is up.
 */
export function cssTime(token: string, element: Element = document.documentElement): number {
  const raw = getComputedStyle(element).getPropertyValue(token).trim();
  if (!raw) return 0;
  const value = parseFloat(raw);
  return raw.endsWith('ms') ? value : value * 1000;
}

export function leave(elements: (Element | null | undefined)[], token: string, done: () => void): void {
  const present = elements.filter((e): e is Element => !!e);
  const time = cssTime(token);
  if (!present.length || time <= 0) {
    done();
    return;
  }
  for (const element of present) element.classList.add('is-leaving');
  setTimeout(done, time);
}
