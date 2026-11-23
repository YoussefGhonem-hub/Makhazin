import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MkAutocomplete } from './autocomplete';
import { SelectOption } from './options';

const PARTNERS: SelectOption<string>[] = [
  { value: 'p1', label: 'شركة النور', hint: 'C-1001' },
  { value: 'p2', label: 'Nile Supplies', hint: 'C-1002' },
  { value: 'p3', label: 'Nour Foods', hint: 'C-1003', disabled: true },
  { value: 'p4', label: 'Delta Trading', hint: 'C-1004' },
];

@Component({
  imports: [ReactiveFormsModule, MkAutocomplete],
  template: `
    <mk-autocomplete inputId="partner" ariaLabel="Partner" [options]="partners" [formControl]="partner" (optionSelected)="picked.set($event.label)" />
    <mk-autocomplete inputId="free" ariaLabel="City" [options]="partners" freeText [(value)]="city" />
    <mk-autocomplete inputId="remote" ariaLabel="User" [search]="find" [minLength]="2" [(value)]="user" />
  `,
})
class Host {
  readonly partners = PARTNERS;
  readonly partner = new FormControl<string | null>(null);
  readonly city = signal<string | null>(null);
  readonly user = signal<number | null>(null);
  readonly picked = signal<string | null>(null);
  readonly queries: string[] = [];
  readonly find = async (query: string): Promise<SelectOption<number>[]> => {
    this.queries.push(query);
    return [{ value: 7, label: `Sara ${query}` }];
  };
}

describe('MkAutocomplete', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const input = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(`#${id}`)!;
  const overlay = () => document.querySelector<HTMLElement>('.cdk-overlay-container');
  const options = () => [...(overlay()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
  const type = (id: string, text: string) => {
    input(id).value = text;
    input(id).dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const key = (id: string, key: string) => {
    input(id).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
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

  it('is a combobox with list autocomplete, collapsed at first', () => {
    const box = input('partner');
    expect(box.getAttribute('role')).toBe('combobox');
    expect(box.getAttribute('aria-autocomplete')).toBe('list');
    expect(box.getAttribute('aria-expanded')).toBe('false');
    expect(box.getAttribute('aria-label')).toBe('Partner');
  });

  it('suggests matches as the user types (Arabic letter forms folded)', () => {
    type('partner', 'نور');
    expect(input('partner').getAttribute('aria-expanded')).toBe('true');
    expect(input('partner').getAttribute('aria-controls')).toBe(overlay()!.querySelector('[role="listbox"]')!.id);
    expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining('شركة النور')]);
    type('partner', 'n');
    expect(options()).toHaveLength(3);
  });

  it('moves with the arrows past disabled suggestions and takes one with Enter', () => {
    type('partner', 'n');
    key('partner', 'ArrowDown');
    expect(document.getElementById(input('partner').getAttribute('aria-activedescendant')!)?.textContent).toContain('Nile Supplies');
    key('partner', 'ArrowDown');
    const active = document.getElementById(input('partner').getAttribute('aria-activedescendant')!)!;
    expect(active.textContent).toContain('Delta Trading');
    expect(active.getAttribute('aria-selected')).toBe('true');
    key('partner', 'Enter');
    expect(host.partner.value).toBe('p4');
    expect(host.picked()).toBe('Delta Trading');
    expect(input('partner').value).toBe('Delta Trading');
    expect(input('partner').getAttribute('aria-expanded')).toBe('false');
  });

  it('closes with Escape, then clears with a second Escape', () => {
    host.partner.setValue('p2');
    fixture.detectChanges();
    expect(input('partner').value).toBe('Nile Supplies');
    type('partner', 'Nile');
    key('partner', 'Escape');
    expect(input('partner').getAttribute('aria-expanded')).toBe('false');
    key('partner', 'Escape');
    expect(host.partner.value).toBeNull();
    expect(input('partner').value).toBe('');
  });

  it('drops typed text that matches nothing on blur, and marks touched', () => {
    type('partner', 'zzz');
    expect(host.partner.value).toBeNull();
    input('partner').dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
    expect(input('partner').value).toBe('');
    expect(host.partner.touched).toBe(true);
  });

  it('keeps free text as the value when allowed', () => {
    type('free', 'Mansoura');
    expect(host.city()).toBe('Mansoura');
    input('free').dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
    expect(input('free').value).toBe('Mansoura');
  });

  it('asks the server once enough is typed', async () => {
    type('remote', 's');
    expect(input('remote').getAttribute('aria-expanded')).toBe('false');
    type('remote', 'sa');
    await new Promise((r) => setTimeout(r, 300));
    fixture.detectChanges();
    expect(host.queries).toEqual(['sa']);
    expect(options()[0].textContent).toContain('Sara sa');
    options()[0].click();
    fixture.detectChanges();
    expect(host.user()).toBe(7);
  });

  it('follows the form disabled state', () => {
    host.partner.disable();
    fixture.detectChanges();
    expect(input('partner').disabled).toBe(true);
  });
});
