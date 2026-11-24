import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormArray, FormControl, FormGroup } from '@angular/forms';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { Lookups } from '../lookups/lookups';
import { LineEditor } from './line-editor';
import type { LineChange, LineColumn, LineItemEvent } from './line-editor.types';
import { AccountLineForm, accountLineColumns, accountLineForm, oneSided } from './line-presets';

type Line = FormGroup<{ description: FormControl<string>; quantity: FormControl<number | null>; price: FormControl<number | null> }>;
const line = (description = '', quantity: number | null = null, price: number | null = null): Line =>
  new FormGroup({ description: new FormControl(description, { nonNullable: true }), quantity: new FormControl<number | null>(quantity), price: new FormControl<number | null>(price) });

const COLUMNS: LineColumn<Line>[] = [
  { field: 'description', headerKey: 'Description', kind: 'text' },
  { field: 'quantity', headerKey: 'Quantity', kind: 'quantity', width: '100px', total: true },
  { field: 'price', headerKey: 'Price', kind: 'money', width: '100px' },
  { field: 'amount', headerKey: 'Amount', kind: 'computed', format: 'money', total: true, value: (l) => (l.controls.quantity.value ?? 0) * (l.controls.price.value ?? 0) },
  { field: 'cost', headerKey: 'Cost', kind: 'computed', format: 'money', sensitive: 'sensitive.viewCost', value: () => 1 },
];

@Component({
  imports: [LineEditor],
  template: `
    <mk-line-editor id="items" [lines]="lines" [columns]="columns" [newLine]="newLine" [readonly]="readonly()" [serverErrors]="errors()" [context]="{ currency: 'EGP' }" (cellChange)="changes.push($event)" />
    <mk-line-editor id="journal" [lines]="journal" [columns]="journalColumns" [newLine]="newJournalLine" [context]="{ companyId: 'c1', currency: 'EGP' }" [onItem]="fill" />
  `,
})
class Host {
  readonly lines = new FormArray<Line>([line('Rice', 2, 10), line('Oil', 1, 25.5)]);
  readonly columns = COLUMNS;
  readonly newLine = () => line();
  readonly readonly = signal(false);
  readonly errors = signal<Record<string, string>>({});
  readonly changes: LineChange<Line>[] = [];
  readonly journal = new FormArray<AccountLineForm>([oneSided(accountLineForm({ accountId: 'a1', debit: 100 })), oneSided(accountLineForm({ accountId: 'a2', credit: 90 }))]);
  readonly journalColumns = accountLineColumns({ costCenter: false });
  readonly newJournalLine = () => oneSided(accountLineForm());
  readonly filled: LineItemEvent[] = [];
  readonly fill = (event: LineItemEvent) => {
    this.filled.push(event);
  };
}

describe('LineEditor (document lines)', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const editor = (id: string) => el().querySelector<HTMLElement>(`#${id}`)!;
  const rows = (id = 'items') => [...editor(id).querySelectorAll<HTMLElement>('tbody tr[data-line]')];
  const input = (row: number, field: string) => rows()[row].querySelector<HTMLInputElement>(`[data-edit="${field}"] input`)!;
  const key = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    fixture.detectChanges();
  };
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0));
    }
    fixture.detectChanges();
  };

  beforeEach(async () => {
    const session = { can: (p?: string | null) => p !== 'sensitive.viewCost', canAny: () => true, tenant: signal(null) };
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        { provide: SessionService, useValue: session },
        { provide: BranchContext, useValue: { company: signal({ id: 'c1', country: 'EG', baseCurrency: 'EGP' }) } },
        {
          provide: Lookups,
          useValue: {
            accounts: async () => [
              { id: 'a1', code: '5101', nameAr: 'إيجار', nameEn: 'Rent', isActive: true, isGroup: false, isControl: false, type: 'Expense' },
              { id: 'a2', code: '1101', nameAr: 'نقدية', nameEn: 'Cash', isActive: true, isGroup: false, isControl: false, type: 'Asset' },
            ],
          },
        },
      ],
    });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    await settle();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('shows the columns, the computed values and the totals; a sensitive column hides without its permission', () => {
    const headers = [...editor('items').querySelectorAll('thead th')].map((th) => th.textContent!.trim());
    expect(headers).toEqual(['#', 'Description', 'Quantity', 'Price', 'Amount', expect.any(String)]);
    expect(rows()[0].querySelector('[class*="kind-computed"]')!.textContent).toContain('20.00');
    const totals = [...editor('items').querySelectorAll('tfoot td')].map((td) => td.textContent!.trim());
    expect(totals[2]).toBe('3');
    expect(totals[4]).toBe('45.50');
  });

  it('follows every keystroke in the computed cells and totals', async () => {
    host.lines.at(1).controls.quantity.setValue(3);
    await settle();
    expect(rows()[1].querySelector('[class*="kind-computed"]')!.textContent).toContain('76.50');
    expect(editor('items').querySelector('tfoot')!.textContent).toContain('96.50');
    expect(host.changes.map((c) => `${c.index}:${c.field}=${c.value}`)).toEqual(['1:quantity=3']);
  });

  it('moves along the row with Enter, then to the next line, and adds a line after the last one', async () => {
    input(0, 'description').focus();
    key(input(0, 'description'), 'Enter');
    expect(document.activeElement).toBe(input(0, 'quantity'));
    input(1, 'price').focus();
    key(input(1, 'price'), 'Enter');
    await settle();
    expect(host.lines.length).toBe(3);
    expect(document.activeElement).toBe(input(2, 'description'));
    // The new line is blank: Enter at its end does not add another.
    input(2, 'price').focus();
    key(input(2, 'price'), 'Enter');
    await settle();
    expect(host.lines.length).toBe(3);
  });

  it('moves up and down in the same column, and to the next cell from the edge of the text', () => {
    input(0, 'quantity').focus();
    key(input(0, 'quantity'), 'ArrowDown');
    expect(document.activeElement).toBe(input(1, 'quantity'));
    key(input(1, 'quantity'), 'ArrowUp');
    expect(document.activeElement).toBe(input(0, 'quantity'));
    const description = input(0, 'description');
    description.focus();
    description.setSelectionRange(1, 1);
    key(description, 'ArrowRight');
    expect(document.activeElement).toBe(description);
    description.setSelectionRange(4, 4);
    key(description, 'ArrowRight');
    expect(document.activeElement).toBe(input(0, 'quantity'));
  });

  it('duplicates with Ctrl+D, inserts with Ctrl+Enter and deletes with Ctrl+Delete', async () => {
    input(0, 'price').focus();
    key(input(0, 'price'), 'd', { ctrlKey: true });
    await settle();
    expect(host.lines.getRawValue().map((l) => l.description)).toEqual(['Rice', 'Rice', 'Oil']);
    key(input(1, 'price'), 'Enter', { ctrlKey: true });
    await settle();
    expect(host.lines.getRawValue().map((l) => l.description)).toEqual(['Rice', 'Rice', '', 'Oil']);
    input(2, 'description').focus();
    key(input(2, 'description'), 'Delete', { ctrlKey: true });
    await settle();
    expect(host.lines.getRawValue().map((l) => l.description)).toEqual(['Rice', 'Rice', 'Oil']);
    expect(host.lines.dirty).toBe(true);
  });

  it("shows a line's errors under it: its controls' and the server's", async () => {
    host.lines.at(0).controls.quantity.setErrors({ server: 'MUST_BE_POSITIVE' });
    host.lines.at(0).controls.quantity.markAsTouched();
    host.errors.set({ 'lines.1': 'STOCK_SHORT', 'lines.0.quantity': 'MUST_BE_POSITIVE' });
    await settle();
    const errors = [...editor('items').querySelectorAll('tr.line-error td[role="alert"]')].map((td) => td.textContent!.trim());
    expect(errors.length).toBe(2);
    expect(errors[0]).toContain('Quantity:');
    expect(rows()[0].querySelector('[data-edit="quantity"]')!.classList).toContain('invalid');
  });

  it('shows text without tools when read-only (a posted document)', async () => {
    host.readonly.set(true);
    await settle();
    expect(editor('items').querySelectorAll('tbody input').length).toBe(0);
    expect(editor('items').querySelector('.tools')).toBeNull();
    expect(rows()[0].textContent).toContain('Rice');
    expect(rows()[1].querySelector('.kind-money')!.textContent).toContain('25.50');
  });

  it('tells whether account lines balance', async () => {
    expect(editor('journal').querySelector('.balance.off')!.textContent).toContain('10.00');
    host.journal.at(1).controls.credit.setValue(100);
    await settle();
    expect(editor('journal').querySelector('.balance.on')).not.toBeNull();
  });
});
