import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReportParams, ReportsApi } from '../../core/api/api-reports';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import type { GridColumn } from '../data-grid/data-grid.types';
import { ReportPage, defaultRows, periodRange } from './report-page';

interface Row {
  id: string;
  name: string;
  region: string;
  net: number;
  cost?: number;
}

class FakeReports {
  readonly runs: { url: string; params: ReportParams }[] = [];
  readonly exports: { url: string; format: string; lang: string; params: ReportParams }[] = [];
  async report(url: string, params: ReportParams) {
    this.runs.push({ url, params });
    return { rows: [{ id: '1', name: 'Noor', region: 'Cairo', net: 100 }, { id: '2', name: 'Delta', region: 'Cairo', net: 50.25 }, { id: '3', name: 'Nile', region: 'Giza', net: 10 }] };
  }
  async export(url: string, format: string, lang: string, params: ReportParams) {
    this.exports.push({ url, format, lang, params });
    return { blob: new Blob(['x']), fileName: 'report.xlsx' };
  }
}

@Component({
  imports: [ReportPage],
  template: `<mk-report-page gridId="spec-report" url="/api/sales/reports/sales" [columns]="columns" [params]="params()" [filters]="['period', 'company', 'branch']" />`,
})
class Host {
  readonly params = signal<ReportParams>({ groupBy: 'customer' });
  readonly columns: GridColumn<Row>[] = [
    { field: 'name', headerKey: '', label: 'Customer' },
    { field: 'region', headerKey: '', label: 'Region', groupable: true },
    { field: 'net', headerKey: '', label: 'Net', type: 'money', currency: 'EGP' },
    { field: 'cost', headerKey: '', label: 'Cost', type: 'money', sensitive: 'sensitive.viewCost' },
  ];
}

describe('ReportPage (the report frame)', () => {
  let fixture: ComponentFixture<Host>;
  let reports: FakeReports;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async (ms = 300) => {
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, ms));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    reports = new FakeReports();
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        { provide: ReportsApi, useValue: reports },
        { provide: SessionService, useValue: { can: (p?: string | null) => !p || p !== 'sensitive.viewCost', canAny: () => true, tenant: signal(null) } },
        {
          provide: BranchContext,
          useValue: { companies: signal([{ id: 'c1', code: 'A', nameAr: 'أ', nameEn: 'A' }]), activeBranches: signal([]), company: signal({ id: 'c1' }) },
        },
      ],
    });
    fixture = TestBed.createComponent(Host);
    document.body.appendChild(fixture.nativeElement);
    await settle();
  });

  afterEach(() => fixture.destroy());

  it('runs the report with the period, the company and the page filters, and shows the rows with a totals row', () => {
    expect(reports.runs.length).toBe(1);
    const { url, params } = reports.runs[0];
    const month = periodRange('thisMonth');
    expect(url).toBe('/api/sales/reports/sales');
    expect(params).toEqual({ from: month.from, to: month.to, companyId: 'c1', branchId: null, groupBy: 'customer' });
    expect(el().querySelectorAll('tbody tr[data-row="data"]').length).toBe(3);
    expect(el().querySelector('tfoot')!.textContent).toContain('160.25');
    // The cost column is sensitive and the user may not see costs.
    expect([...el().querySelectorAll('thead th')].map((th) => th.textContent!.trim())).not.toContain('Cost');
  });

  it('runs again when a filter changes', async () => {
    fixture.componentInstance.params.set({ groupBy: 'item' });
    await settle();
    expect(reports.runs.length).toBe(2);
    expect(reports.runs[1].params['groupBy']).toBe('item');
  });

  it("exports through the backend's <url>/export with the same filters", async () => {
    const menu = el().querySelector<HTMLButtonElement>('.toolbar mk-menu-button button')!;
    menu.click();
    fixture.detectChanges();
    const excel = document.querySelector<HTMLElement>('.cdk-overlay-container [role="menuitem"]')!;
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => undefined;
    excel.click();
    await settle(0);
    expect(reports.exports).toEqual([expect.objectContaining({ url: '/api/sales/reports/sales', format: 'xlsx', params: expect.objectContaining({ groupBy: 'customer', companyId: 'c1' }) })]);
  });
});

describe('report helpers', () => {
  it('finds the rows of an answer', () => {
    expect(defaultRows([1, 2])).toEqual([1, 2]);
    expect(defaultRows({ rows: [1] })).toEqual([1]);
    expect(defaultRows({ lines: [2] })).toEqual([2]);
    expect(defaultRows({ totals: 1 })).toEqual([]);
  });

  it('knows the usual periods', () => {
    expect(periodRange('thisMonth', '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodRange('lastMonth', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(periodRange('thisYear', '2026-05-05')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodRange('today', '2026-05-05')).toEqual({ from: '2026-05-05', to: '2026-05-05' });
  });
});
