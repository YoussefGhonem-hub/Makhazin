import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionService } from '../../core/session/session.service';
import { DataGrid } from '../data-grid/data-grid';
import type { GridColumn } from '../data-grid/data-grid.types';
import { SensitiveDirective, SensitiveFields, hasField } from './sensitive';

class FakeSession {
  readonly granted = signal<string[]>([]);
  readonly permissions = computed(() => new Set(this.granted()));
  readonly tenant = signal(null);
  can(permission?: string | null): boolean {
    return !permission || this.permissions().has(permission);
  }
  canAny(list: readonly string[]): boolean {
    return list.some((p) => this.permissions().has(p));
  }
}

interface Row {
  id: number;
  name: string;
  net: number;
  costBase?: number;
}

@Component({
  imports: [SensitiveDirective, DataGrid],
  template: `
    <span id="margin" *mkSensitive="'sensitive.viewMargin'; of: doc(); field: 'marginBase'">{{ doc().marginBase }}</span>
    <mk-data-grid gridId="sensitive-spec" [rows]="rows()" [columns]="columns" totals [searchable]="false" />
  `,
})
class Host {
  readonly doc = signal<{ marginBase?: number }>({ marginBase: 12 });
  readonly rows = signal<Row[]>([
    { id: 1, name: 'Noor', net: 100, costBase: 60 },
    { id: 2, name: 'Delta', net: 50.5, costBase: 30 },
  ]);
  readonly columns: GridColumn<Row>[] = [
    { field: 'name', headerKey: '', label: 'Name' },
    { field: 'net', headerKey: '', label: 'Net', type: 'money', currency: 'KWD' },
    { field: 'costBase', headerKey: '', label: 'Cost', type: 'money', sensitive: 'sensitive.viewCost' },
  ];
}

describe('sensitive fields (cost, margin, purchase prices)', () => {
  let session: FakeSession;

  beforeEach(() => {
    localStorage.clear();
    session = new FakeSession();
    TestBed.configureTestingModule({ providers: [{ provide: SessionService, useValue: session }] });
  });

  it('knows a field the backend left out from a null one', () => {
    expect(hasField({ a: null }, 'a')).toBe(true);
    expect(hasField({}, 'a')).toBe(false);
    expect(hasField(null, 'a')).toBe(false);
  });

  it('shows a guarded field only with the permission and when the records carry it', () => {
    const sensitive = TestBed.inject(SensitiveFields);
    expect(sensitive.shown('sensitive.viewCost')).toBe(false);
    session.granted.set(['sensitive.viewCost']);
    expect(sensitive.shown('sensitive.viewCost')).toBe(true);
    expect(sensitive.shown('sensitive.viewCost', 'costBase', [{ costBase: 1 }])).toBe(true);
    expect(sensitive.shown('sensitive.viewCost', 'costBase', [{ net: 1 }])).toBe(false);
    expect(sensitive.shown('sensitive.viewCost', 'costBase', [])).toBe(true);
    const columns = [{ field: 'net' }, { field: 'costBase', sensitive: 'sensitive.viewCost' }];
    expect(sensitive.columns(columns, [{ net: 1 }]).map((c) => c.field)).toEqual(['net']);
  });

  it('hides grid columns and fields the user may not see, and sums the rest in a totals row', () => {
    const fixture = TestBed.createComponent(Host);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const headers = () => [...el.querySelectorAll('thead th')].map((th) => th.textContent!.trim());
    expect(headers()).toEqual(['Name', 'Net']);
    expect(el.querySelector('#margin')).toBeNull();
    // KWD amounts show with 3 decimals; the totals row sums every filtered row.
    expect(el.querySelector('tfoot')!.textContent).toContain('150.500');

    session.granted.set(['sensitive.viewCost', 'sensitive.viewMargin']);
    fixture.detectChanges();
    expect(headers()).toEqual(['Name', 'Net', 'Cost']);
    expect(el.querySelector('#margin')!.textContent).toBe('12');

    // A field the server left out hides the column even with the permission.
    fixture.componentInstance.rows.set([{ id: 1, name: 'Noor', net: 100 }]);
    fixture.componentInstance.doc.set({});
    fixture.detectChanges();
    expect(headers()).toEqual(['Name', 'Net']);
    expect(el.querySelector('#margin')).toBeNull();
    fixture.destroy();
  });
});
