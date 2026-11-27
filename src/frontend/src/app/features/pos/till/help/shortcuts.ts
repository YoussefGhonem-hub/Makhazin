/**
 * The till's keyboard (DESIGN §10.3: the barcode box keeps the focus; shortcuts are shown in the tooltips and the help overlay).
 */
export type TillAction =
  | 'help'
  | 'search'
  | 'customer'
  | 'quantity'
  | 'discount'
  | 'documentDiscount'
  | 'price'
  | 'return'
  | 'pay'
  | 'cash'
  | 'remove'
  | 'cancel'
  | 'up'
  | 'down';

export interface TillShortcut {
  action: TillAction;
  /** As shown (`F9`, `Shift+F6`). */
  keys: string;
}

export const TILL_SHORTCUTS: readonly TillShortcut[] = [
  { action: 'help', keys: 'F1' },
  { action: 'search', keys: 'F2' },
  { action: 'customer', keys: 'F3' },
  { action: 'quantity', keys: 'F4' },
  { action: 'discount', keys: 'F6' },
  { action: 'documentDiscount', keys: 'Shift+F6' },
  { action: 'price', keys: 'F7' },
  { action: 'return', keys: 'F8' },
  { action: 'pay', keys: 'F9' },
  { action: 'cash', keys: 'F10' },
  { action: 'remove', keys: 'Del' },
  { action: 'up', keys: '↑' },
  { action: 'down', keys: '↓' },
  { action: 'cancel', keys: 'Esc' },
];

/** The action of a key press at the counter (null for any other key). Arrows and Delete only act from an empty barcode box. */
export function shortcutFor(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>, barcodeEmpty: boolean): TillAction | null {
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  switch (event.key) {
    case 'F1':
      return 'help';
    case 'F2':
      return 'search';
    case 'F3':
      return 'customer';
    case 'F4':
      return 'quantity';
    case 'F6':
      return event.shiftKey ? 'documentDiscount' : 'discount';
    case 'F7':
      return 'price';
    case 'F8':
      return 'return';
    case 'F9':
      return 'pay';
    case 'F10':
      return 'cash';
    case 'Delete':
      return barcodeEmpty ? 'remove' : null;
    case 'ArrowUp':
      return barcodeEmpty ? 'up' : null;
    case 'ArrowDown':
      return barcodeEmpty ? 'down' : null;
    case 'Escape':
      return 'cancel';
    default:
      return null;
  }
}

/** A label with its shortcut for a tooltip: `Pay (F9)`. */
export function withKeys(label: string, action: TillAction): string {
  const shortcut = TILL_SHORTCUTS.find((s) => s.action === action);
  return shortcut ? `${label} (${shortcut.keys})` : label;
}
