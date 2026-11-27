import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { PostingGroupInfo, PostingRuleDto, ResolvedAccountDto } from '../../../core/api/api-accounting.types';
import { ApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';
import { AccountPicker } from '../../../shared/pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope, CompanySelect, companyData } from '../common/company-scope';
import { PostingFilter, PurposeRow, bySpecificity, fixable, problemCount, purposeGroups, purposeRows } from './posting-view';

interface Editing {
  row: PurposeRow;
  /** The override being changed, or `new` for another one; null for the company default. */
  override: PostingRuleDto | 'new' | null;
}

/**
 * The posting setup (P5, SPEC §8.2): for each purpose the account of the company, with overrides by
 * item group and partner group. What has no account stands out with its fix: the country template's
 * account, created if the chart lacks it, or any other account.
 */
@Component({
  selector: 'mk-posting-setup-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    NamePipe,
    DigitsPipe,
    AccountPicker,
    CompanySelect,
    Badge,
    EmptyState,
    Field,
    Icon,
    MkButton,
    MkDialog,
    MkDialogFooter,
    MkIconButton,
    MkRadioGroup,
    MkSelect,
    Page,
    SkeletonList,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './posting-setup.page.html',
  styleUrl: './posting-setup.page.scss',
})
export class PostingSetupPage {
  private readonly api = inject(AccountingApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  protected readonly scope = inject(CompanyScope);

  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.postingSetup, 'edit'), ACCOUNTING_MODULE));
  /** Creating an account from a suggestion needs the chart's permission too. */
  protected readonly canFix = computed(() => this.canEdit() && this.session.can(perm(ACCOUNTING.accounts, 'create'), ACCOUNTING_MODULE));
  private readonly canChart = computed(() => this.session.can(perm(ACCOUNTING.accounts, 'view'), ACCOUNTING_MODULE));

  protected readonly data = companyData(async (companyId) => {
    const [purposes, rules, suggestions, groups, accounts] = await Promise.all([
      this.api.purposes(),
      this.api.postingRules(companyId),
      this.api.postingSuggestions(companyId),
      this.api.postingGroups(),
      this.canChart() ? this.lookups.accounts(companyId).catch(() => null) : Promise.resolve(null),
    ]);
    return { rows: purposeRows(purposes, rules, suggestions, accounts), itemGroups: groups.itemGroups, partnerGroups: groups.partnerGroups };
  });

  protected readonly filter = signal<PostingFilter>('all');
  protected readonly search = signal('');
  protected readonly open = signal<ReadonlySet<string>>(new Set());
  protected readonly editing = signal<Editing | null>(null);
  protected readonly busy = signal(false);
  protected readonly fixing = signal<string | null>(null);
  protected readonly dialogError = signal<string | null>(null);
  protected readonly testing = signal(false);
  protected readonly resolved = signal<ResolvedAccountDto | null>(null);
  protected readonly resolveError = signal<string | null>(null);

  protected readonly rows = computed(() => this.data.value()?.rows ?? []);
  protected readonly groups = computed(() => purposeGroups(this.rows(), this.filter(), this.search()));
  protected readonly problems = computed(() => problemCount(this.rows()));
  protected readonly fixableRows = computed(() => fixable(this.rows()));
  protected readonly filterOptions = computed(() => [
    { value: 'all' as const, label: this.i18n.t('accounting.posting.filterAll') },
    { value: 'missing' as const, label: this.i18n.t('accounting.posting.filterMissing', { count: this.problems() }) },
    { value: 'overrides' as const, label: this.i18n.t('accounting.posting.filterOverrides') },
  ]);

  private readonly fb = inject(FormBuilder);
  protected readonly form = this.fb.group({
    accountId: this.fb.control<string | null>(null, Validators.required),
    itemGroupId: this.fb.control<string | null>(null),
    partnerGroupId: this.fb.control<string | null>(null),
  });
  protected readonly testForm = this.fb.group({
    purpose: this.fb.control<string | null>(null, Validators.required),
    itemGroupId: this.fb.control<string | null>(null),
    partnerGroupId: this.fb.control<string | null>(null),
  });
  private readonly testPurpose = signal<string | null>(null);

  protected readonly itemGroupOptions = computed(() => this.groupOptions(this.data.value()?.itemGroups ?? [], 'accounting.posting.anyItemGroup'));
  protected readonly partnerGroupOptions = computed(() => this.groupOptions(this.data.value()?.partnerGroups ?? [], 'accounting.posting.anyPartnerGroup'));
  protected readonly purposeOptions = computed<SelectOption<string>[]>(() => this.rows().map((r) => ({ value: r.purpose.key, label: this.i18n.name(r.purpose), group: this.i18n.locale() === 'ar' ? r.purpose.groupAr : r.purpose.groupEn })));
  protected readonly testRow = computed(() => this.rows().find((r) => r.purpose.key === this.testPurpose()) ?? null);

  constructor() {
    // Opening the screen with purposes missing shows them first.
    effect(() => {
      const rows = this.data.value()?.rows;
      untracked(() => {
        if (rows && this.filter() === 'missing' && !problemCount(rows)) this.filter.set('all');
      });
    });
    this.testForm.controls.purpose.valueChanges.subscribe((p) => this.testPurpose.set(p));
    this.testForm.valueChanges.subscribe(() => {
      this.resolved.set(null);
      this.resolveError.set(null);
    });
  }

  private groupOptions(groups: readonly PostingGroupInfo[], anyKey: string): SelectOption<string | null>[] {
    return [{ value: null, label: this.i18n.t(anyKey) }, ...groups.filter((g) => g.isActive).map((g) => ({ value: g.id, label: this.i18n.name(g), hint: g.code }))];
  }

  protected accountName(rule: Pick<PostingRuleDto, 'accountNameAr' | 'accountNameEn'>): string {
    return this.i18n.locale() === 'ar' ? rule.accountNameAr : rule.accountNameEn;
  }

  protected groupName(kind: 'item' | 'partner', id: string | null): string {
    if (!id) return this.i18n.t(kind === 'item' ? 'accounting.posting.anyItemGroup' : 'accounting.posting.anyPartnerGroup');
    const list = kind === 'item' ? this.data.value()?.itemGroups : this.data.value()?.partnerGroups;
    const group = list?.find((g) => g.id === id);
    return group ? `${group.code} · ${this.i18n.name(group)}` : '—';
  }

  protected overridesOf(row: PurposeRow): PostingRuleDto[] {
    return [...row.overrides].sort(bySpecificity);
  }

  protected canOverride(row: PurposeRow): boolean {
    return row.purpose.byItemGroup || row.purpose.byPartnerGroup;
  }

  protected toggle(key: string): void {
    this.open.update((set) => {
      const next = new Set(set);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  // ---- Change an account -----------------------------------------------------------------------

  protected edit(row: PurposeRow, override: Editing['override']): void {
    const rule = override === 'new' ? null : (override ?? row.rule);
    this.dialogError.set(null);
    this.form.reset({
      accountId: rule?.accountId ?? (override === null ? (row.suggestion?.accountId ?? null) : null),
      itemGroupId: override && override !== 'new' ? override.itemGroupId : null,
      partnerGroupId: override && override !== 'new' ? override.partnerGroupId : null,
    });
    const fixed = override !== 'new';
    this.form.controls.itemGroupId[fixed ? 'disable' : 'enable']({ emitEvent: false });
    this.form.controls.partnerGroupId[fixed ? 'disable' : 'enable']({ emitEvent: false });
    this.editing.set({ row, override });
  }

  protected async save(): Promise<void> {
    const editing = this.editing();
    const companyId = this.scope.companyId();
    if (!editing || !companyId || this.busy()) return;
    const v = this.form.getRawValue();
    if (editing.override === 'new' && !v.itemGroupId && !v.partnerGroupId) {
      this.dialogError.set(this.i18n.t('accounting.posting.pickGroup'));
      return;
    }
    if (this.form.invalid || !v.accountId) {
      this.form.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      await this.api.savePostingRule({ companyId, purpose: editing.row.purpose.key, accountId: v.accountId, itemGroupId: v.itemGroupId, partnerGroupId: v.partnerGroupId });
      this.editing.set(null);
      this.notify.success('accounting.posting.saved', { name: this.i18n.name(editing.row.purpose) });
      if (editing.override) this.open.update((set) => new Set([...set, editing.row.purpose.key]));
      await this.data.load();
    } catch (error) {
      if (!applyServerErrors(this.form, ApiError.from(error))) this.dialogError.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(row: PurposeRow, rule: PostingRuleDto): Promise<void> {
    const isDefault = !rule.itemGroupId && !rule.partnerGroupId;
    const ok = await this.confirm.ask({
      titleKey: isDefault ? 'accounting.posting.clearTitle' : 'accounting.posting.removeTitle',
      messageKey: isDefault ? 'accounting.posting.clearText' : 'accounting.posting.removeText',
      params: { name: this.i18n.name(row.purpose) },
      acceptKey: 'common.delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.deletePostingRule(rule.id);
      this.notify.success('accounting.posting.removed');
      await this.data.load();
    } catch (error) {
      this.notify.error(error);
    }
  }

  // ---- Fix what is not mapped ------------------------------------------------------------------

  /** Maps one purpose (or all the fixable ones) to the template's account, creating it when the chart lacks it. */
  protected async fix(row: PurposeRow | null): Promise<void> {
    const companyId = this.scope.companyId();
    const rows = row ? [row] : this.fixableRows();
    if (!companyId || !rows.length || this.fixing()) return;
    if (!row) {
      const ok = await this.confirm.ask({ titleKey: 'accounting.posting.fixAllTitle', messageKey: 'accounting.posting.fixAllText', params: { count: rows.length }, acceptKey: 'accounting.posting.fixAll' });
      if (!ok) return;
    }
    this.fixing.set(row?.purpose.key ?? '*');
    try {
      const applied = await this.api.applyPostingSuggestions(companyId, rows.map((r) => r.purpose.key));
      this.lookups.invalidate('accounts');
      this.notify.success('accounting.posting.fixed', { count: applied.length });
      await this.data.load();
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.fixing.set(null);
    }
  }

  // ---- Which account would a document use? -----------------------------------------------------

  protected startTest(): void {
    this.testForm.reset({ purpose: null, itemGroupId: null, partnerGroupId: null });
    this.testing.set(true);
  }

  protected async resolve(): Promise<void> {
    const companyId = this.scope.companyId();
    const v = this.testForm.getRawValue();
    if (!companyId || !v.purpose) {
      this.testForm.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    this.resolveError.set(null);
    try {
      this.resolved.set(await this.api.resolvePosting(companyId, v.purpose, v.itemGroupId, v.partnerGroupId));
    } catch (error) {
      this.resolved.set(null);
      this.resolveError.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
