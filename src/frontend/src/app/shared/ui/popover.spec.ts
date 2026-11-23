import { InteractivityChecker } from '@angular/cdk/a11y';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkPopover } from './popover';

@Component({
  imports: [MkPopover],
  template: `
    <button id="open" type="button" (click)="pop.toggle($event)" [attr.aria-expanded]="pop.visible()">Filters</button>
    <button id="other" type="button">Other</button>
    <mk-popover #pop ariaLabel="Filters" (shown)="events.push('shown')" (hidden)="events.push('hidden')">
      <p>Pick filters</p>
      <button id="inside" type="button">Apply</button>
    </mk-popover>
  `,
})
class Host {
  readonly events: string[] = [];
  readonly unused = signal(0);
}

describe('MkPopover', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
  const panel = () => document.querySelector<HTMLElement>('.cdk-overlay-container .mk-popover');

  beforeEach(() => {
    // jsdom has no layout, so the CDK would call every element hidden; buttons count as tabbable here.
    const isButton = (e: HTMLElement) => e.tagName === 'BUTTON';
    TestBed.configureTestingModule({ providers: [{ provide: InteractivityChecker, useValue: { isFocusable: isButton, isTabbable: isButton } }] });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  async function open(): Promise<void> {
    button('open').focus();
    button('open').click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('opens as a labelled, non-modal dialog tied to its trigger, focusing the first control', async () => {
    await open();
    expect(panel()?.getAttribute('role')).toBe('dialog');
    expect(panel()?.getAttribute('aria-label')).toBe('Filters');
    expect(panel()?.hasAttribute('aria-modal')).toBe(false);
    expect(button('open').getAttribute('aria-expanded')).toBe('true');
    expect(button('open').getAttribute('aria-controls')).toBe(panel()!.id);
    expect(document.activeElement).toBe(button('inside'));
    expect(host.events).toEqual(['shown']);
  });

  it('closes with Escape and gives focus back to the trigger', async () => {
    await open();
    button('inside').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(panel()).toBeNull();
    expect(button('open').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button('open'));
    expect(host.events).toEqual(['shown', 'hidden']);
  });

  it('toggles from its trigger', async () => {
    await open();
    button('open').click();
    fixture.detectChanges();
    expect(panel()).toBeNull();
  });

  it('closes when focus moves elsewhere on the page, not into another overlay', async () => {
    await open();
    const nested = document.createElement('button');
    document.querySelector('.cdk-overlay-container')!.appendChild(nested);
    button('inside').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: nested }));
    fixture.detectChanges();
    expect(panel()).not.toBeNull();
    button('inside').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: button('other') }));
    fixture.detectChanges();
    expect(panel()).toBeNull();
  });
});
