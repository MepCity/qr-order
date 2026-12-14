import { describe, expect, it } from 'vitest';
import { trapTarget } from './dialog-focus';

describe('dialog focus trap', () => {
  const controls = ['amount', 'reason', 'confirm', 'cancel'];

  it('wraps Tab from the last control to the first and Shift+Tab back', () => {
    expect(trapTarget(controls, 'cancel', false)).toBe('amount');
    expect(trapTarget(controls, 'amount', true)).toBe('cancel');
  });

  it('leaves moves inside the dialog to the browser', () => {
    expect(trapTarget(controls, 'amount', false)).toBeNull();
    expect(trapTarget(controls, 'confirm', true)).toBeNull();
  });

  it('pulls focus that left the dialog back in', () => {
    expect(trapTarget(controls, 'page-button', false)).toBe('amount');
    expect(trapTarget(controls, null, true)).toBe('cancel');
  });

  it('does nothing in a dialog without controls', () => {
    expect(trapTarget([], 'x', false)).toBeNull();
  });
});
