import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PreferencesService } from '../../core/theme/preferences.service';
import { MK_TABS } from './tabs';

@Component({
  imports: [MK_TABS],
  template: `
    <mk-tabs [(value)]="tab">
      <mk-tab-list ariaLabel="Account">
        <mk-tab value="profile">Profile</mk-tab>
        <mk-tab value="security">Security</mk-tab>
        <mk-tab value="old" [disabled]="true">Old</mk-tab>
        <mk-tab value="sessions" controls="sessions-region">Sessions</mk-tab>
      </mk-tab-list>
      <mk-tab-panel value="profile"><p id="p1">Profile panel</p></mk-tab-panel>
      <mk-tab-panel value="security"><p id="p2">Security panel</p></mk-tab-panel>
    </mk-tabs>
  `,
})
class Host {
  readonly tab = signal('profile');
}

describe('MkTabs', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const tabs = () => [...el().querySelectorAll<HTMLElement>('[role="tab"]')];
  const panels = () => [...el().querySelectorAll<HTMLElement>('[role="tabpanel"]')];
  const key = (target: HTMLElement, key: string) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  };

  function start(locale: 'ar' | 'en' = 'en'): void {
    localStorage.clear();
    TestBed.inject(PreferencesService).setLocale(locale);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  }

  afterEach(() => fixture.destroy());

  it('links tabs and panels and shows only the chosen panel', () => {
    start();
    expect(el().querySelector('[role="tablist"]')!.getAttribute('aria-label')).toBe('Account');
    const [profile, security] = tabs();
    expect(profile.getAttribute('aria-selected')).toBe('true');
    expect(security.getAttribute('aria-selected')).toBe('false');
    expect(profile.getAttribute('aria-controls')).toBe(panels()[0].id);
    expect(panels()[0].getAttribute('aria-labelledby')).toBe(profile.id);
    expect(tabs()[3].getAttribute('aria-controls')).toBe('sessions-region');
    expect(el().querySelector('#p1')).not.toBeNull();
    expect(el().querySelector('#p2')).toBeNull();
    expect(panels()[1].hidden).toBe(true);
  });

  it('has one tab stop, the chosen tab', () => {
    start();
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('moves and selects with the arrows, skipping disabled tabs, with Home and End', () => {
    start();
    tabs()[0].focus();
    key(tabs()[0], 'ArrowRight');
    expect(host.tab()).toBe('security');
    expect(document.activeElement).toBe(tabs()[1]);
    key(tabs()[1], 'ArrowRight');
    expect(host.tab()).toBe('sessions');
    key(tabs()[3], 'ArrowRight');
    expect(host.tab()).toBe('profile');
    key(tabs()[0], 'End');
    expect(host.tab()).toBe('sessions');
    key(tabs()[3], 'Home');
    expect(host.tab()).toBe('profile');
    expect(el().querySelector('#p1')).not.toBeNull();
  });

  it('mirrors the arrows in Arabic', () => {
    start('ar');
    tabs()[0].focus();
    key(tabs()[0], 'ArrowLeft');
    expect(host.tab()).toBe('security');
    key(tabs()[1], 'ArrowRight');
    expect(host.tab()).toBe('profile');
  });

  it('selects on click, Enter and Space, but not a disabled tab', () => {
    start();
    tabs()[1].click();
    fixture.detectChanges();
    expect(host.tab()).toBe('security');
    tabs()[2].click();
    fixture.detectChanges();
    expect(host.tab()).toBe('security');
    expect(tabs()[2].getAttribute('aria-disabled')).toBe('true');
    key(tabs()[0], 'Enter');
    expect(host.tab()).toBe('profile');
    key(tabs()[3], ' ');
    expect(host.tab()).toBe('sessions');
  });
});
