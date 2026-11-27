import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TaxApi } from '../../../core/api/api-tax';
import type { EInvoiceIssue, EtaReceiptSettingsDto, TaxCodeDto, TaxSettingsDto, UnitDto } from '../../../core/api/api-tax.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { CompanyScope, CompanySelect, companyData } from '../../accounting/common/company-scope';
import { TAX, TAX_MODULE } from '../tax.access';
import { fixTarget, isVatLike, isZeroRate, itemCodeProblem } from '../tax-rules';
import { BranchTaxDialog } from './branch-tax-dialog';

/** What one branch misses to issue e-invoices, from the readiness check with no lines. */
interface BranchCheck {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  issues: EInvoiceIssue[];
}

export interface Readiness {
  country: string;
  required: boolean;
  settings: TaxSettingsDto | null;
  missingSettings: string[];
  branches: BranchCheck[];
  codes: TaxCodeDto[] | null;
  units: UnitDto[] | null;
  items: number | null;
  eReceipts: EtaReceiptSettingsDto | null;
}

/** The codes an authority cannot read: ETA type and subtype (Egypt), an exemption reason for zero rates (Saudi Arabia). */
export function codesMissingAuthority(codes: readonly TaxCodeDto[], country: string): TaxCodeDto[] {
  return codes.filter((c) => {
    if (!c.isActive || c.country !== country) return false;
    if (country === 'EG') return !c.authorityTaxType || !c.authoritySubtype;
    if (country === 'SA') return isVatLike(c.kind) && isZeroRate(c.kind) && !c.exemptionReasonCode;
    return false;
  });
}

/** The company settings the engine needs to resolve treatments (a partner exempt, export…). */
export function missingSettings(s: TaxSettingsDto | null): string[] {
  if (!s) return [];
  const missing: string[] = [];
  if (!s.defaultCategoryId) missing.push('defaultCategory');
  if (!s.exemptCodeId) missing.push('exemptCode');
  if (!s.zeroRatedCodeId) missing.push('zeroRatedCode');
  if (!s.exportCodeId) missing.push('exportCode');
  if (!s.outOfScopeCodeId) missing.push('outOfScopeCode');
  return missing;
}

/**
 * E-invoice readiness (P8, ADR 0009 §6): everything the authority will ask for, before anything is
 * sent — the company's settings, each branch's seller data, the tax codes' authority codes, the units'
 * codes, the items' GS1 / EGS codes and, in Egypt, the e-receipt setup. Each problem links to its fix.
 */
@Component({
  selector: 'mk-readiness-page',
  imports: [RouterLink, TranslatePipe, NamePipe, DigitsPipe, BranchTaxDialog, CompanySelect, Badge, Icon, MkButton, Page, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './readiness.page.html',
  styleUrl: './readiness.page.scss',
})
export class ReadinessPage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  protected readonly i18n = inject(I18n);
  protected readonly scope = inject(CompanyScope);

  protected readonly canBranch = computed(() => this.session.can('org.branches.edit', 'organization') && this.session.can('org.branches.view', 'organization'));
  protected readonly canCompany = computed(() => this.session.can('org.companies.edit', 'organization'));
  protected readonly editingBranch = signal<string | null>(null);

  protected readonly data = companyData<Readiness>(async (companyId) => {
    const can = (key: string, module = TAX_MODULE) => this.session.can(key, module);
    const country = this.scope.country();
    const branches = this.scope.branches();
    const [settings, checks, codes, units, items, eReceipts] = await Promise.all([
      can(`${TAX.setup}.view`) ? this.api.settings(companyId).catch(() => null) : Promise.resolve(null),
      Promise.all(
        branches.map(async (b) => {
          const result = await this.api.readiness({ companyId, branchId: b.id, kind: 'Invoice', lines: [] }).catch(() => null);
          const issues = (result?.missing ?? []).filter((i) => i.field.startsWith('branch.') || i.field.startsWith('seller.'));
          return { id: b.id, code: b.code, nameAr: b.nameAr, nameEn: b.nameEn, issues, required: result?.required ?? false };
        }),
      ),
      can(`${TAX.codes}.view`) ? this.api.codes(country, null, false).catch(() => null) : Promise.resolve(null),
      can('inv.units.view', 'inventory') ? this.api.units(country).catch(() => null) : Promise.resolve(null),
      can('inv.items.view', 'inventory') && country === 'EG' ? this.api.items('', 500).catch(() => null) : Promise.resolve(null),
      can(`${TAX.setup}.view`) && country === 'EG' ? this.api.eReceiptSettings(companyId).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      country,
      required: checks.some((c) => c.required) || country === 'EG' || country === 'SA',
      settings,
      missingSettings: missingSettings(settings),
      branches: checks,
      codes: codes ? codesMissingAuthority(codes, country) : null,
      units: units ? units.filter((u) => u.isActive && !u.authorityCode) : null,
      items: items ? items.filter((i) => itemCodeProblem(i, null)).length : null,
      eReceipts,
    };
  }, () => false);

  protected readonly problems = computed(() => {
    const d = this.data.value();
    if (!d) return 0;
    return d.missingSettings.length + d.branches.reduce((n, b) => n + b.issues.length, 0) + (d.codes?.length ?? 0) + (d.units?.length ?? 0) + (d.items ?? 0);
  });

  protected issueText(issue: EInvoiceIssue): string {
    return this.i18n.locale() === 'ar' ? issue.messageAr : issue.messageEn;
  }

  protected companyFix(field: string): boolean {
    return fixTarget(field) === 'company';
  }

  protected unitCodes(units: readonly UnitDto[]): string {
    return units.map((u) => u.code).join(' · ');
  }

  protected afterBranch(): void {
    void this.data.load();
  }
}
