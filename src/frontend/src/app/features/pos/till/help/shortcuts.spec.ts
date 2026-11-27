import { describe, expect, it } from 'vitest';
import { TILL_SHORTCUTS, shortcutFor, withKeys } from './shortcuts';

const key = (k: string, o: Partial<KeyboardEvent> = {}) => ({ key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...o });

describe("the till's keyboard", () => {
  it('maps the function keys, and the arrows and Delete only from an empty barcode box', () => {
    expect(shortcutFor(key('F9'), false)).toBe('pay');
    expect(shortcutFor(key('F6', { shiftKey: true }), true)).toBe('documentDiscount');
    expect(shortcutFor(key('F6'), true)).toBe('discount');
    expect(shortcutFor(key('Delete'), true)).toBe('remove');
    expect(shortcutFor(key('Delete'), false)).toBeNull();
    expect(shortcutFor(key('ArrowDown'), true)).toBe('down');
    expect(shortcutFor(key('F9', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(key('a'), true)).toBeNull();
  });

  it('lists every action once and labels tooltips with the keys', () => {
    expect(new Set(TILL_SHORTCUTS.map((s) => s.action)).size).toBe(TILL_SHORTCUTS.length);
    expect(withKeys('Pay', 'pay')).toBe('Pay (F9)');
  });
});
