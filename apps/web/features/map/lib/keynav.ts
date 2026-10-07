/**
 * Keyboard model of the map (01-dashboard.md section 6): the map is ONE tab stop. Arrow keys pan, + and - zoom, 0 resets,
 * PageDown / PageUp move the focus to the next / previous unit (alphabetical), Enter or Space selects the focused unit,
 * Escape clears selection. The table view offers the same actions without a pointer.
 */
export type MapKeyAction =
  | { type: "pan"; dx: number; dy: number }
  | { type: "zoom"; delta: 1 | -1 }
  | { type: "reset" }
  | { type: "focusNext" }
  | { type: "focusPrevious" }
  | { type: "select" }
  | { type: "clear" };

export const PAN_STEP = 80;

export function actionForKey(key: string): MapKeyAction | null {
  switch (key) {
    case "ArrowLeft":
      return { type: "pan", dx: -PAN_STEP, dy: 0 };
    case "ArrowRight":
      return { type: "pan", dx: PAN_STEP, dy: 0 };
    case "ArrowUp":
      return { type: "pan", dx: 0, dy: -PAN_STEP };
    case "ArrowDown":
      return { type: "pan", dx: 0, dy: PAN_STEP };
    case "+":
    case "=":
      return { type: "zoom", delta: 1 };
    case "-":
    case "_":
      return { type: "zoom", delta: -1 };
    case "0":
      return { type: "reset" };
    case "PageDown":
      return { type: "focusNext" };
    case "PageUp":
      return { type: "focusPrevious" };
    case "Enter":
    case " ":
      return { type: "select" };
    case "Escape":
      return { type: "clear" };
    default:
      return null;
  }
}

/** Next code in a cyclic list; starts at the first (or last when going backwards) when nothing is focused. */
export function cycleFocus(codes: readonly string[], current: string | null, direction: 1 | -1): string | null {
  if (codes.length === 0) return null;
  const at = current === null ? -1 : codes.indexOf(current);
  if (at === -1) return direction === 1 ? (codes[0] as string) : (codes[codes.length - 1] as string);
  return codes[(at + direction + codes.length) % codes.length] as string;
}
