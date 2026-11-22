import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkPaginator, PageChange } from './paginator';

@Component({
  imports: [MkPaginator],
  template: `<mk-paginator [page]="page()" [pageSize]="size()" [total]="total()" (pageChange)="changes.push($event); page.set($event.page); size.set($event.pageSize)" />`,
})
class Host {
  readonly page = signal(5);
  readonly size = signal(25);
  readonly total = signal(240);
  readonly changes: PageChange[] = [];
}

describe('MkPaginator', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const numbers = () => [...el().querySelectorAll<HTMLButtonElement>('.number')];
  const byLabel = (label: string) => el().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('is a labelled navigation with the current page marked', () => {
    expect(el().querySelector('nav')!.getAttribute('aria-label')).toBe('ui.pagination');
    const current = numbers().find((b) => b.getAttribute('aria-current') === 'page')!;
    expect(current.textContent?.trim()).toBe('5');
    expect(numbers().filter((b) => b.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('shows the first, last and neighbouring pages with gaps', () => {
    expect(numbers().map((b) => b.textContent?.trim())).toEqual(['1', '4', '5', '6', '10']);
    expect(el().querySelectorAll('.gap')).toHaveLength(2);
  });

  it('moves with previous / next / first / last and page numbers', () => {
    byLabel('ui.nextPage').click();
    fixture.detectChanges();
    expect(host.page()).toBe(6);
    byLabel('ui.previousPage').click();
    byLabel('ui.lastPage').click();
    fixture.detectChanges();
    expect(host.page()).toBe(10);
    expect(byLabel('ui.nextPage').disabled).toBe(true);
    byLabel('ui.firstPage').click();
    fixture.detectChanges();
    expect(host.page()).toBe(1);
    expect(byLabel('ui.previousPage').disabled).toBe(true);
    numbers().at(-1)!.click();
    fixture.detectChanges();
    expect(host.changes.at(-1)).toEqual({ page: 10, pageSize: 25 });
  });

  it('changes the page size and goes back to page 1', () => {
    const select = el().querySelector<HTMLButtonElement>('mk-select [role="combobox"]')!;
    expect(select.getAttribute('aria-label')).toBe('ui.rowsPerPage');
    select.click();
    fixture.detectChanges();
    const options = [...document.querySelectorAll<HTMLElement>('.cdk-overlay-container [role="option"]')];
    options[2].click();
    fixture.detectChanges();
    expect(host.changes.at(-1)).toEqual({ page: 1, pageSize: 50 });
  });

  it('lists every page when there are few', () => {
    host.total.set(60);
    host.page.set(1);
    fixture.detectChanges();
    expect(numbers().map((b) => b.textContent?.trim())).toEqual(['1', '2', '3']);
    expect(el().querySelector('.gap')).toBeNull();
  });
});
