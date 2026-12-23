/**
 * For `mousedown`. A click must not keep the focus, or the next press of the space bar would click the button
 * again. It also takes the focus away from a text box, as a click on the sky does.
 */
export function leaveFocus(event: MouseEvent): void {
  event.preventDefault();
  (document.activeElement as HTMLElement | null)?.blur();
}
