import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkDialog, MkDialogFooter } from './dialog';

@Component({
  imports: [MkDialog, MkDialogFooter],
  template: `
    <button id="opener" type="button" (click)="open.set(true)">Invite</button>
    <mk-dialog [(visible)]="open" header="Invite a user" [kind]="kind()" [dismissable]="dismissable()" [role]="role()" width="30rem" (closed)="closedCount.set(closedCount() + 1)">
      <input id="email" />
      <ng-container mkDialogFooter><button id="send" type="button" (click)="open.set(false)">Send</button></ng-container>
    </mk-dialog>
  `,
})
class Host {
  readonly open = signal(false);
  readonly kind = signal<'dialog' | 'drawer'>('dialog');
  readonly dismissable = signal(true);
  readonly role = signal<'dialog' | 'alertdialog'>('dialog');
  readonly closedCount = signal(0);
}

/** Desktop (a fine pointer) or touch, as ThemeService reads it. */
function stubPointer(fine: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)' ? fine : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe('MkDialog', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const container = () => document.querySelector<HTMLElement>('.cdk-overlay-container');
  const dialog = () => container()?.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? null;

  function start(fine = true): void {
    stubPointer(fine);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  }

  function show(): void {
    host.open.set(true);
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('opens a modal dialog labelled by its title, with the content and footer', () => {
    start();
    expect(dialog()).toBeNull();
    show();
    const d = dialog()!;
    expect(d.getAttribute('aria-modal')).toBe('true');
    const title = container()!.querySelector('.mk-dialog__header h2')!;
    expect(title.textContent).toBe('Invite a user');
    expect(d.getAttribute('aria-labelledby')).toBe(title.id);
    expect(d.querySelector('#email')).not.toBeNull();
    expect(d.querySelector('.mk-dialog__footer #send')).not.toBeNull();
    expect(container()!.querySelector('.mk-dialog-pane')).not.toBeNull();
    expect(container()!.querySelector('.mk-backdrop')).not.toBeNull();
  });

  it('closes with Escape, the close button and the model, and reports it', () => {
    start();
    show();
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    expect(host.open()).toBe(false);
    expect(host.closedCount()).toBe(1);
    show();
    container()!.querySelector<HTMLButtonElement>('.mk-dialog__header button')!.click();
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    show();
    container()!.querySelector<HTMLButtonElement>('#send')!.click();
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    expect(host.closedCount()).toBe(3);
  });

  it('closes on the scrim, unless it must be finished or cancelled', () => {
    start();
    show();
    container()!.querySelector<HTMLElement>('.mk-backdrop')!.click();
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    host.dismissable.set(false);
    fixture.detectChanges();
    show();
    container()!.querySelector<HTMLElement>('.mk-backdrop')!.click();
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    fixture.detectChanges();
    expect(dialog()).not.toBeNull();
  });

  it('can be an alert dialog', () => {
    start();
    host.role.set('alertdialog');
    show();
    expect(dialog()!.getAttribute('role')).toBe('alertdialog');
  });

  it('is a side drawer on desktop', () => {
    start(true);
    host.kind.set('drawer');
    show();
    expect(container()!.querySelector('.mk-drawer-pane .mk-dialog--drawer')).not.toBeNull();
  });

  it('is a bottom sheet on touch (a plain dialog stays a dialog)', () => {
    start(false);
    show();
    expect(container()!.querySelector('.mk-dialog-pane')).not.toBeNull();
    host.open.set(false);
    host.kind.set('drawer');
    fixture.detectChanges();
    show();
    expect(container()!.querySelector('.mk-sheet-pane .mk-dialog--sheet')).not.toBeNull();
  });

  it('gives focus back to what opened it', async () => {
    start();
    const opener = document.getElementById('opener')!;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    await fixture.whenStable();
    host.open.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
  });
});
