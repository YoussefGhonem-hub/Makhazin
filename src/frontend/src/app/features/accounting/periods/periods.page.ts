import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { ClosingPreview, FiscalPeriodDto, FiscalYearDto } from '../../../core/api/api-accounting.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { StatusChip } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope, CompanySelect, companyData } from '../common/company-scope';
import { earlierOpenYear, laterClosedYear, nextYearDate, openPeriods } from './fiscal';

/**
 * Fiscal years and periods (P5, SPEC §8.6): open the next year; close and reopen a month (posting into a
 * closed one needs `sensitive.postClosedPeriod`); close a year, after a look at the entry that moves its
 * net profit to retained earnings, and reopen it.
 */
@Component({
  selector: 'mk-periods-page',
  imports: [RouterLink, TranslatePipe, DatePipe, DigitsPipe, AmountPipe, MoneyPipe, CompanySelect, EmptyState, Field, Icon, MkButton, MkDatePicker, MkDialog, MkDialogFooter, Page, Skeleton, StateSwitcher, StateTemplate, StatusChip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './periods.page.html',
  styleUrl: './periods.page.scss',
})
export class PeriodsPage {
  private readonly api = inject(AccountingApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly lookups = inject(Lookups);
  private readonly branches = inject(BranchContext);
  protected readonly scope = inject(CompanyScope);

  protected readonly canOpen = computed(() => this.session.can(perm(ACCOUNTING.periods, 'create'), ACCOUNTING_MODULE));
  protected readonly canClose = computed(() => this.session.can(perm(ACCOUNTING.periods, 'edit'), ACCOUNTING_MODULE));
  protected readonly canReport = computed(() => this.session.can(perm(ACCOUNTING.reports, 'view'), ACCOUNTING_MODULE));

  protected readonly data = companyData((companyId) => this.api.fiscalYears(companyId));
  /** The newest year first; the one that holds today is marked. */
  protected readonly years = computed(() => [...(this.data.value() ?? [])].sort((a, b) => (a.startDate < b.startDate ? 1 : -1)));
  protected readonly today = todayIso();
  protected readonly busy = signal<string | null>(null);
  private readonly users = signal<Record<string, string>>({});

  protected readonly opening = signal(false);
  protected readonly openDate = signal<string | null>(null);
  protected readonly openError = signal<string | null>(null);

  protected readonly closing = signal<FiscalYearDto | null>(null);
  protected readonly preview = signal<ClosingPreview | null>(null);
  protected readonly previewError = signal<string | null>(null);

  protected readonly previewTotals = computed(() => {
    const lines = this.preview()?.lines ?? [];
    return { debit: lines.reduce((s, l) => s + l.debit, 0), credit: lines.reduce((s, l) => s + l.credit, 0) };
  });

  protected monthName(period: FiscalPeriodDto): string {
    return period.startDate;
  }

  protected isCurrent(period: FiscalPeriodDto): boolean {
    return this.today >= period.startDate && this.today <= period.endDate;
  }

  protected openCount(year: FiscalYearDto): number {
    return openPeriods(year);
  }

  protected earlier(year: FiscalYearDto): FiscalYearDto | null {
    return earlierOpenYear(this.data.value() ?? [], year);
  }

  protected later(year: FiscalYearDto): FiscalYearDto | null {
    return laterClosedYear(this.data.value() ?? [], year);
  }

  protected branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected accountName(line: { accountNameAr: string; accountNameEn: string }): string {
    return this.i18n.locale() === 'ar' ? line.accountNameAr : line.accountNameEn;
  }

  /** Who closed a period (resolved once per person). */
  protected closedBy(id: string | null): string | null {
    if (!id) return null;
    const known = this.users()[id];
    if (known === undefined) {
      queueMicrotask(() => {
        if (this.users()[id] !== undefined) return;
        this.users.update((all) => ({ ...all, [id]: '' }));
        void this.lookups.user(id).then((u) => u && this.users.update((all) => ({ ...all, [id]: u.displayName })), () => undefined);
      });
    }
    return known || null;
  }

  // ---- Periods ---------------------------------------------------------------------------------

  protected async closePeriod(period: FiscalPeriodDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.periods.closeTitle', messageKey: 'accounting.periods.closeText', acceptKey: 'accounting.periods.close' });
    if (ok) await this.run(period.id, () => this.api.closePeriod(period.id), 'accounting.periods.closed');
  }

  protected async reopenPeriod(period: FiscalPeriodDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.periods.reopenTitle', messageKey: 'accounting.periods.reopenText', acceptKey: 'accounting.periods.reopen' });
    if (ok) await this.run(period.id, () => this.api.reopenPeriod(period.id), 'accounting.periods.reopened');
  }

  private async run(key: string, action: () => Promise<unknown>, doneKey: string): Promise<boolean> {
    this.busy.set(key);
    try {
      await action();
      this.notify.success(doneKey);
      await this.data.load();
      return true;
    } catch (error) {
      this.notify.error(error);
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  // ---- Years -----------------------------------------------------------------------------------

  protected startOpen(): void {
    this.openDate.set(nextYearDate(this.data.value() ?? [], this.today));
    this.openError.set(null);
    this.opening.set(true);
  }

  protected async openYear(): Promise<void> {
    const companyId = this.scope.companyId();
    const date = this.openDate();
    if (!companyId || !date || this.busy()) return;
    this.busy.set('open');
    this.openError.set(null);
    try {
      const year = await this.api.createFiscalYear(companyId, date);
      this.opening.set(false);
      this.notify.success('accounting.periods.yearOpened', { name: year.name });
      await this.data.load();
    } catch (error) {
      this.openError.set(this.errors.describe(error));
    } finally {
      this.busy.set(null);
    }
  }

  protected async startClose(year: FiscalYearDto): Promise<void> {
    this.preview.set(null);
    this.previewError.set(null);
    this.closing.set(year);
    try {
      this.preview.set(await this.api.closingPreview(year.id));
    } catch (error) {
      this.previewError.set(this.errors.describe(error));
    }
  }

  protected async closeYear(): Promise<void> {
    const year = this.closing();
    if (!year || this.busy()) return;
    this.busy.set('close');
    this.previewError.set(null);
    try {
      await this.api.closeYear(year.id);
      this.closing.set(null);
      this.notify.success('accounting.periods.yearClosed', { name: year.name });
      await this.data.load();
    } catch (error) {
      this.previewError.set(this.errors.describe(error));
    } finally {
      this.busy.set(null);
    }
  }

  protected async reopenYear(year: FiscalYearDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.periods.reopenYearTitle', messageKey: 'accounting.periods.reopenYearText', params: { name: year.name }, acceptKey: 'accounting.periods.reopen', danger: true });
    if (ok) await this.run(year.id, () => this.api.reopenYear(year.id), 'accounting.periods.yearReopened');
  }
}
