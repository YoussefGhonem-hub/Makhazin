import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Field } from './form/field';
import { SelectOption } from './options';
import { MkSelect } from './select';

const BRANCHES: SelectOption<string>[] = [
  { value: 'cai', label: 'Cairo' },
  { value: 'alx', label: 'Alexandria' },
  { value: 'gzy', label: 'Giza', disabled: true },
  { value: 'ryd', label: 'Riyadh', group: 'Saudi Arabia' },
  { value: 'jed', label: 'Jeddah', group: 'Saudi Arabia' },
];

@Component({
  imports: [ReactiveFormsModule, Field, MkSelect],
  template: `
    <mk-field for="branch" label="Branch" [control]="branch">
      <mk-select inputId="branch" [options]="options()" [formControl]="branch" clearable [filter]="filter()" />
    </mk-field>
    <mk-select inputId="many" ariaLabel="Roles" [options]="options()" multiple [(value)]="roles" />
    <mk-select inputId="remote" ariaLabel="Partner" [search]="find" [(value)]="partner" />
    <mk-select inputId="long" ariaLabel="Item" [options]="long" />
  `,
})
class Host {
  readonly options = signal(BRANCHES);
  readonly filter = signal(false);
  readonly branch = new FormControl<string | null>('alx');
  readonly roles = signal<string[] | null>(['cai']);
  readonly partner = signal<number | null>(null);
  readonly queries: string[] = [];
  readonly long: SelectOption<number>[] = Array.from({ length: 120 }, (_, i) => ({ value: i, label: `Item ${i}` }));
  readonly find = async (query: string): Promise<SelectOption<number>[]> => {
    this.queries.push(query);
    return [
      { value: 1, label: `Nile ${query}` },
      { value: 2, label: 'Delta' },
    ];
  };
}

describe('MkSelect', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const trigger = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(`#${id}`)!;
  const overlay = () => document.querySelector<HTMLElement>('.cdk-overlay-container')!;
  const listbox = () => overlay().querySelector<HTMLElement>('[role="listbox"]');
  const options = () => [...overlay().querySelectorAll<HTMLElement>('[role="option"]')];
  const active = (id: string) => document.getElementById(trigger(id).getAttribute('aria-activedescendant') ?? '');
  const key = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('is a select-only combobox, labelled by its field, showing the chosen label', () => {
    const t = trigger('branch');
    expect(t.getAttribute('role')).toBe('combobox');
    expect(t.getAttribute('aria-haspopup')).toBe('listbox');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(t.getAttribute('aria-labelledby')).toBe('branch-label');
    expect(t.textContent).toContain('Alexandria');
    expect(trigger('many').getAttribute('aria-label')).toBe('Roles');
  });

  it('opens with ArrowDown on the chosen option, moves past disabled ones and chooses with Enter', () => {
    const t = trigger('branch');
    t.focus();
    key(t, 'ArrowDown');
    expect(t.getAttribute('aria-expanded')).toBe('true');
    expect(t.getAttribute('aria-controls')).toBe(listbox()!.id);
    expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false', 'false']);
    expect(options()[2].getAttribute('aria-disabled')).toBe('true');
    expect(active('branch')?.textContent).toContain('Alexandria');
    expect(overlay().querySelector('[role="presentation"]')?.textContent).toContain('Saudi Arabia');
    key(t, 'ArrowDown');
    expect(active('branch')?.textContent).toContain('Riyadh');
    key(t, 'Enter');
    expect(host.branch.value).toBe('ryd');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(t);
  });

  it('goes to the ends with Home / End, closes with Escape without a change', () => {
    const t = trigger('branch');
    key(t, 'Enter');
    key(t, 'End');
    expect(active('branch')?.textContent).toContain('Jeddah');
    key(t, 'Home');
    expect(active('branch')?.textContent).toContain('Cairo');
    key(t, 'Escape');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(host.branch.value).toBe('alx');
  });

  it('chooses with a click', () => {
    trigger('branch').click();
    fixture.detectChanges();
    options()[0].click();
    fixture.detectChanges();
    expect(host.branch.value).toBe('cai');
    expect(host.branch.dirty).toBe(true);
  });

  it('jumps to a match when typing on the closed select', () => {
    key(trigger('branch'), 'j');
    expect(host.branch.value).toBe('jed');
  });

  it('clears with the clear button and with Delete', () => {
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('mk-select .mk-field-box__action')!.click();
    fixture.detectChanges();
    expect(host.branch.value).toBeNull();
    host.branch.setValue('cai');
    fixture.detectChanges();
    key(trigger('branch'), 'Delete');
    expect(host.branch.value).toBeNull();
  });

  it('filters with a search box that carries aria-activedescendant', async () => {
    host.filter.set(true);
    fixture.detectChanges();
    key(trigger('branch'), 'ArrowDown');
    await fixture.whenStable();
    const search = overlay().querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(document.activeElement).toBe(search);
    expect(trigger('branch').hasAttribute('aria-activedescendant')).toBe(false);
    search.value = 'ria';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(options().map((o) => o.textContent?.trim())).toEqual(['Alexandria']);
    expect(document.getElementById(search.getAttribute('aria-activedescendant')!)?.textContent).toContain('Alexandria');
    key(search, 'Enter');
    expect(host.branch.value).toBe('alx');
  });

  it('lets several be chosen, stays open and shows chips', () => {
    const t = trigger('many');
    key(t, 'ArrowDown');
    expect(listbox()!.getAttribute('aria-multiselectable')).toBe('true');
    options()[1].click();
    fixture.detectChanges();
    expect(host.roles()).toEqual(['cai', 'alx']);
    expect(listbox()).not.toBeNull();
    options()[0].click();
    fixture.detectChanges();
    expect(host.roles()).toEqual(['alx']);
    key(t, 'Escape');
    expect(t.querySelectorAll('.chip')).toHaveLength(1);
  });

  it('marks touched when Tab closes the list, and follows disabled', () => {
    const t = trigger('branch');
    key(t, 'ArrowDown');
    key(t, 'Tab');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(host.branch.touched).toBe(true);
    host.branch.disable();
    fixture.detectChanges();
    expect(t.disabled).toBe(true);
    t.click();
    fixture.detectChanges();
    expect(listbox()).toBeNull();
  });

  it('asks the server for options as the user types', async () => {
    key(trigger('remote'), 'ArrowDown');
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    expect(host.queries).toEqual(['']);
    const search = overlay().querySelector<HTMLInputElement>('input[role="combobox"]')!;
    search.value = 'Al';
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 300));
    fixture.detectChanges();
    expect(host.queries).toEqual(['', 'Al']);
    expect(options()[0].textContent).toContain('Nile Al');
    options()[0].click();
    fixture.detectChanges();
    expect(host.partner()).toBe(1);
    expect(trigger('remote').textContent).toContain('Nile Al');
  });

  it('scrolls long lists virtually', () => {
    key(trigger('long'), 'ArrowDown');
    expect(overlay().querySelector('cdk-virtual-scroll-viewport[role="listbox"]')).not.toBeNull();
  });
});
