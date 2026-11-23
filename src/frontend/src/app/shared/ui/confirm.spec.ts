import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConfirmHost, ConfirmService } from './confirm';

describe('ConfirmService and ConfirmHost', () => {
  let fixture: ComponentFixture<ConfirmHost>;
  let confirm: ConfirmService;
  const dialog = () => document.querySelector<HTMLElement>('.cdk-overlay-container [role="alertdialog"]');
  const buttons = () => [...(dialog()?.querySelectorAll<HTMLButtonElement>('.mk-dialog__footer button') ?? [])];

  beforeEach(() => {
    fixture = TestBed.createComponent(ConfirmHost);
    confirm = TestBed.inject(ConfirmService);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('asks in an alert dialog with the title, message and the two answers', () => {
    void confirm.ask({ titleKey: 'users.removeTitle', messageKey: 'users.removeMessage', acceptKey: 'common.delete', danger: true });
    fixture.detectChanges();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog()!.querySelector('h2')!.textContent).toBe('users.removeTitle');
    expect(dialog()!.querySelector('.message')!.textContent).toBe('users.removeMessage');
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(['common.cancel', 'common.delete']);
    expect(buttons()[1].classList).toContain('mk-btn--danger');
    // No close icon: the answer is Cancel or the action.
    expect(dialog()!.querySelector('.mk-dialog__header button')).toBeNull();
  });

  it('resolves true on accept and false on cancel', async () => {
    const accepted = confirm.ask({ titleKey: 'a' });
    fixture.detectChanges();
    expect(buttons()[1].classList).toContain('mk-btn--filled');
    buttons()[1].click();
    fixture.detectChanges();
    await expect(accepted).resolves.toBe(true);
    expect(confirm.pending()).toBeNull();
    const cancelled = confirm.ask({ titleKey: 'b' });
    fixture.detectChanges();
    buttons()[0].click();
    fixture.detectChanges();
    await expect(cancelled).resolves.toBe(false);
  });

  it('cancels with Escape', async () => {
    const answer = confirm.ask({ titleKey: 'a' });
    fixture.detectChanges();
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    fixture.detectChanges();
    await expect(answer).resolves.toBe(false);
    expect(dialog()).toBeNull();
  });

  it('answers an earlier question with false when a new one is asked', async () => {
    const first = confirm.ask({ titleKey: 'first' });
    void confirm.ask({ titleKey: 'second' });
    await expect(first).resolves.toBe(false);
  });
});
