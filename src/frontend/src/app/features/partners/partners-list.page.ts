import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { PartnerRow } from '../../core/api/api-partners.types';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { CanDirective } from '../../core/session/can.directive';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import type { MenuItem } from '../../shared/ui/menu';
import { MkMenuButton } from '../../shared/ui/menu';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { countryName } from './partner-model';
import { PARTNERS, PARTNERS_MODULE } from './partners.access';
import { scopedListSource } from './scoped-list';

type Scope = 'all' | 'customer' | 'vendor';

/**
 * Customers and vendors (`bp.partners`): one list, with everyone, customers only or vendors only (the
 * choice is in the address). One partner can be both. Import and the recycle bin are in the menu.
 */
@Component({
  selector: 'mk-partners-list-page',
  imports: [TranslatePipe, RouterLink, CanDirective, Page, DataGrid, GridCell, MkButton, MkMenuButton, MkRadioGroup, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="titleKey() | t" [subtitle]="'partners.list.hint' | t" width="wide">
      @if (more().length) {
        <mk-menu-button mkActions [items]="more()" [label]="'partners.list.more' | t" />
      }
      <a *mkCan="perm(PARTNERS.partners, 'create'); module: MODULE" mkActions mkButton="filled" routerLink="/partners/new" [queryParams]="newParams()">
        <mk-icon name="plus" />{{ newKey() | t }}
      </a>
      <mk-data-grid
        gridId="bp.partners"
        [source]="list"
        [emptyTitle]="'partners.list.empty' | t"
        [emptyMessage]="'partners.list.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? (newKey() | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event)"
      >
        <mk-radio-group
          mkGridActions
          appearance="segmented"
          [options]="scopes()"
          [value]="scope()"
          (valueChange)="setScope($any($event))"
          [ariaLabel]="'partners.list.scope' | t"
        />
        <ng-template mkCell="isCustomer" let-row>
          @if ($any(row).isCustomer) {
            <mk-badge tone="info">{{ 'partners.roles.Customer' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="isVendor" let-row>
          @if ($any(row).isVendor) {
            <mk-badge tone="warning">{{ 'partners.roles.Vendor' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class PartnersListPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly perm = perm;

  /** Query parameter: `customer` or `vendor`. */
  readonly role = input<string | null>(null);

  protected readonly scope = computed<Scope>(() => (this.role() === 'customer' ? 'customer' : this.role() === 'vendor' ? 'vendor' : 'all'));
  private readonly fixed = computed(() => {
    const scope = this.scope();
    const fixed: Record<string, string> = {};
    if (scope !== 'all') fixed[scope === 'customer' ? 'isCustomer' : 'isVendor'] = 'true';
    return fixed;
  });
  protected readonly titleKey = computed(() => ({ all: 'partners.title', customer: 'partners.customers', vendor: 'partners.vendors' })[this.scope()]);
  protected readonly newKey = computed(() => ({ all: 'partners.new.any', customer: 'partners.new.customer', vendor: 'partners.new.vendor' })[this.scope()]);
  protected readonly newParams = computed(() => (this.scope() === 'all' ? {} : { role: this.scope() }));
  protected readonly canCreate = computed(() => this.session.can(perm(PARTNERS.partners, 'create'), PARTNERS_MODULE));
  protected readonly scopes = computed(() => [
    { value: 'all', label: this.i18n.t('partners.list.all') },
    { value: 'customer', label: this.i18n.t('partners.customers') },
    { value: 'vendor', label: this.i18n.t('partners.vendors') },
  ]);

  protected readonly list = scopedListSource<PartnerRow>('bp.partners', this.fixed, { columns: this.columns() });

  protected readonly more = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [];
    if (this.canCreate() && this.session.hasModule('workspace')) items.push({ label: this.i18n.t('partners.list.import'), icon: 'file-up', routerLink: '/imports/bp.partners' });
    if (this.session.can(perm(PARTNERS.partners, 'edit'), PARTNERS_MODULE) && this.session.hasModule('workspace')) {
      items.push({ label: this.i18n.t('nav.recycleBin'), icon: 'recycle-bin', routerLink: '/recycle-bin' });
    }
    return items;
  });

  constructor() {
    void this.list.load();
  }

  /** The name in the user's language leads; the other one stays in the column picker. */
  private columns() {
    const locale = () => this.i18n.locale();
    return {
      code: { ltr: true, mobile: 'meta' as const, width: '120px' },
      get nameAr() {
        return { mobile: locale() === 'ar' ? ('title' as const) : ('none' as const), hidden: locale() !== 'ar' };
      },
      get nameEn() {
        return { mobile: locale() === 'en' ? ('title' as const) : ('none' as const), hidden: locale() !== 'en' };
      },
      type: { value: (r: PartnerRow) => this.i18n.t(`partners.types.${r.type}`), hidden: true },
      isCustomer: { type: 'custom' as const, width: '100px' },
      isVendor: { type: 'custom' as const, width: '100px' },
      country: { value: (r: PartnerRow) => countryName(r.country, this.i18n.locale()), hidden: true },
      taxNumber: { ltr: true },
      currencyCode: { hidden: true },
      groupName: { mobile: 'subtitle' as const },
      phone: { ltr: true, hidden: true },
      mobile: { ltr: true, mobile: 'meta' as const },
      isActive: { type: 'custom' as const, mobile: 'status' as const, width: '110px' },
    };
  }

  protected setScope(scope: Scope): void {
    void this.router.navigate([], { queryParams: { role: scope === 'all' ? null : scope }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: PartnerRow): void {
    void this.router.navigate(['/partners', row.id]);
  }

  protected create(): void {
    void this.router.navigate(['/partners/new'], { queryParams: this.newParams() });
  }
}
