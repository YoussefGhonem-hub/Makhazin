import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Icon } from './icon/icon';
import { MenuItem, MkContextMenuTrigger, MkMenu, MkMenuButton, MkMenuItem, MkMenuTrigger } from './menu';

@Component({
  imports: [MkMenu, MkMenuItem, MkMenuTrigger, MkContextMenuTrigger, MkMenuButton, Icon],
  template: `
    <button id="more" type="button" [mkMenuTriggerFor]="menu">More</button>
    <ng-template #menu>
      <div mkMenu>
        <button mkMenuItem (triggered)="log.push('edit')"><mk-icon name="pencil" />Edit</button>
        <button mkMenuItem disabled>Archive</button>
        <button mkMenuItem danger (triggered)="log.push('delete')">Delete</button>
      </div>
    </ng-template>
    <div id="area" [mkContextMenuTriggerFor]="menu">Right-click</div>
    <mk-menu-button id="data" [items]="items()" label="Row actions" />
  `,
})
class Host {
  readonly log: string[] = [];
  readonly items = signal<MenuItem[]>([
    { label: 'Open', icon: 'external-link', command: () => this.log.push('open') },
    { separator: true },
    { label: 'Mine only', checked: true, command: () => this.log.push('mine') },
    { label: 'Settings', routerLink: '/settings' },
    { label: 'Remove', danger: true, disabled: true },
  ]);
}

describe('menus', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const overlay = () => document.querySelector<HTMLElement>('.cdk-overlay-container');
  const menu = () => overlay()?.querySelector<HTMLElement>('[role="menu"]') ?? null;
  const items = () => [...(menu()?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
  // The CDK menu reads keyCode.
  const CODES: Record<string, number> = { ArrowDown: 40, ArrowUp: 38, Escape: 27, Enter: 13 };
  const key = (target: Element, key: string) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: CODES[key], bubbles: true, cancelable: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('opens a menu from its button with the ARIA of a menu button', () => {
    const trigger = document.getElementById('more')!;
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(menu()?.classList).toContain('mk-menu');
    expect(items().map((i) => i.getAttribute('role'))).toEqual(['menuitem', 'menuitem', 'menuitem']);
    expect(items()[1].getAttribute('aria-disabled')).toBe('true');
    expect(items()[2].classList).toContain('is-danger');
  });

  it('runs an item and closes; Escape closes and returns focus', () => {
    const trigger = document.getElementById('more')!;
    trigger.click();
    fixture.detectChanges();
    items()[0].click();
    fixture.detectChanges();
    expect(host.log).toEqual(['edit']);
    expect(menu()).toBeNull();
    trigger.focus();
    key(trigger, 'ArrowDown');
    expect(menu()).not.toBeNull();
    expect(document.activeElement).toBe(items()[0]);
    // Disabled items stay focusable in a menu (APG), they just do nothing.
    key(menu()!, 'ArrowDown');
    expect(document.activeElement).toBe(items()[1]);
    key(menu()!, 'ArrowUp');
    expect(document.activeElement).toBe(items()[0]);
    key(menu()!, 'Escape');
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens on right-click', () => {
    document.getElementById('area')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    fixture.detectChanges();
    expect(menu()).not.toBeNull();
  });

  it('builds a menu from data: separators, checkable entries, links, disabled', () => {
    const button = document.querySelector<HTMLButtonElement>('#data button')!;
    expect(button.getAttribute('aria-label')).toBe('Row actions');
    button.click();
    fixture.detectChanges();
    expect(menu()!.querySelector('[role="separator"]')).not.toBeNull();
    const [open, mine, settings, remove] = items();
    expect(mine.getAttribute('role')).toBe('menuitemcheckbox');
    expect(mine.getAttribute('aria-checked')).toBe('true');
    expect(settings.tagName).toBe('A');
    expect(settings.getAttribute('href')).toBe('/settings');
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    open.click();
    fixture.detectChanges();
    expect(host.log).toEqual(['open']);
  });
});
