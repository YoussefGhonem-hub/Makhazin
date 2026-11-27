import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { PartnersApi } from '../../../core/api/api-partners';
import type { PartnerGroupDto, PaymentTermDto } from '../../../core/api/api-partners.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { MK_TABS } from '../../../shared/ui/tabs';
import { loadable } from '../../../shared/util/loadable';
import { PARTNERS, PARTNERS_MODULE } from '../partners.access';
import { PartnerGroupDialog } from './group-dialog';
import { PaymentTermDialog } from './term-dialog';

type Tab = 'groups' | 'terms';

/**
 * Settings of customers and vendors: the groups (each one a posting group with its own receivable or payable account)
 * and the payment terms due dates come from. A group or terms in use cannot be deleted: switch them off instead.
 */
@Component({
  selector: 'mk-partners-settings-page',
  imports: [TranslatePipe, CanDirective, Page, MK_TABS, DataGrid, GridCell, MkButton, Badge, Icon, PartnerGroupDialog, PaymentTermDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.settings.title' | t" [subtitle]="'partners.settings.hint' | t">
      <mk-tabs [value]="active()" (valueChange)="setTab($any($event))">
        <mk-tab-list [ariaLabel]="'partners.settings.title' | t">
          <mk-tab value="groups">{{ 'partners.groups.title' | t }}</mk-tab>
          <mk-tab value="terms">{{ 'partners.terms.title' | t }}</mk-tab>
        </mk-tab-list>
        <mk-tab-panel value="groups">
          <p class="help">{{ 'partners.groups.help' | t }}</p>
          <mk-data-grid
            gridId="partners.groups"
            [rows]="groups.value() ?? []"
            [columns]="groupColumns()"
            [loading]="groups.loading()"
            [error]="groups.error()"
            [clickable]="canEdit()"
            [rowActions]="canEdit() ? groupActions : null"
            [emptyTitle]="'partners.groups.empty' | t"
            [emptyMessage]="'partners.groups.emptyHint' | t"
            [emptyActionLabel]="canCreate() ? ('partners.groups.new' | t) : null"
            (emptyAction)="editGroup(null)"
            (retry)="groups.load()"
            (rowClick)="canEdit() && editGroup($event)"
          >
            <button *mkCan="perm(PARTNERS.setup, 'create'); module: MODULE" mkGridActions type="button" mkButton="filled" size="sm" (click)="editGroup(null)"><mk-icon name="plus" />{{ 'partners.groups.new' | t }}</button>
            <ng-template mkCell="isActive" let-row>
              <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
            </ng-template>
          </mk-data-grid>
        </mk-tab-panel>
        <mk-tab-panel value="terms">
          <p class="help">{{ 'partners.terms.help' | t }}</p>
          <mk-data-grid
            gridId="partners.terms"
            [rows]="terms.value() ?? []"
            [columns]="termColumns()"
            [loading]="terms.loading()"
            [error]="terms.error()"
            [clickable]="canEdit()"
            [rowActions]="canEdit() ? termActions : null"
            [emptyTitle]="'partners.terms.empty' | t"
            [emptyMessage]="'partners.terms.emptyHint' | t"
            [emptyActionLabel]="canCreate() ? ('partners.terms.new' | t) : null"
            (emptyAction)="editTerm(null)"
            (retry)="terms.load()"
            (rowClick)="canEdit() && editTerm($event)"
          >
            <button *mkCan="perm(PARTNERS.setup, 'create'); module: MODULE" mkGridActions type="button" mkButton="filled" size="sm" (click)="editTerm(null)"><mk-icon name="plus" />{{ 'partners.terms.new' | t }}</button>
            <ng-template mkCell="isActive" let-row>
              <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
            </ng-template>
          </mk-data-grid>
        </mk-tab-panel>
      </mk-tabs>
    </mk-page>
    <mk-partner-group-dialog [(visible)]="groupOpen" [group]="group()" (saved)="groups.load()" />
    <mk-payment-term-dialog [(visible)]="termOpen" [term]="term()" (saved)="terms.load()" />
  `,
  styles: `
    .help { margin: 0 0 12px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class PartnersSettingsPage implements OnInit {
  private readonly api = inject(PartnersApi);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  protected readonly PARTNERS = PARTNERS;
  protected readonly MODULE = PARTNERS_MODULE;
  protected readonly perm = perm;

  readonly tab = input<string | null>(null);
  protected readonly active = computed<Tab>(() => (this.tab() === 'terms' ? 'terms' : 'groups'));
  protected readonly canEdit = computed(() => this.session.can(perm(PARTNERS.setup, 'edit'), PARTNERS_MODULE));
  protected readonly canCreate = computed(() => this.session.can(perm(PARTNERS.setup, 'create'), PARTNERS_MODULE));

  protected readonly groups = loadable(() => this.api.groups());
  protected readonly terms = loadable(() => this.api.paymentTerms());
  protected readonly groupOpen = signal(false);
  protected readonly group = signal<PartnerGroupDto | null>(null);
  protected readonly termOpen = signal(false);
  protected readonly term = signal<PaymentTermDto | null>(null);

  protected readonly groupColumns = computed<GridColumn<PartnerGroupDto>[]>(() => [
    { field: 'code', headerKey: 'partners.fields.code', ltr: true, width: '140px', mobile: 'meta' },
    { field: 'name', headerKey: 'partners.fields.name', value: (g) => this.i18n.name(g), mobile: 'title' },
    { field: 'notes', headerKey: 'partners.fields.notes', value: (g) => g.notes ?? '', mobile: 'subtitle' },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', width: '120px', mobile: 'status' },
  ]);
  protected readonly termColumns = computed<GridColumn<PaymentTermDto>[]>(() => [
    { field: 'code', headerKey: 'partners.fields.code', ltr: true, width: '140px', mobile: 'meta' },
    { field: 'name', headerKey: 'partners.fields.name', value: (t) => this.i18n.name(t), mobile: 'title' },
    { field: 'rule', headerKey: 'partners.terms.kind', value: (t) => this.rule(t), mobile: 'subtitle', sortable: false },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', width: '120px', mobile: 'status' },
  ]);

  protected readonly groupActions = (g: PartnerGroupDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.editGroup(g) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.removeGroup(g) },
  ];
  protected readonly termActions = (t: PaymentTermDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.editTerm(t) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.removeTerm(t) },
  ];

  ngOnInit(): void {
    void this.groups.load();
    void this.terms.load();
  }

  /** "30 days", "30 days after the month's end", "3 installments". */
  private rule(t: PaymentTermDto): string {
    if (t.kind === 'Installments') return this.i18n.t('partners.terms.rule.installments', { count: t.installments.length });
    if (t.kind === 'EndOfMonth') return this.i18n.t('partners.terms.rule.endOfMonth', { count: t.days });
    return this.i18n.t('partners.terms.rule.net', { count: t.days });
  }

  protected setTab(tab: Tab): void {
    void this.router.navigate([], { queryParams: { tab: tab === 'groups' ? null : tab }, replaceUrl: true });
  }

  protected editGroup(group: PartnerGroupDto | null): void {
    this.group.set(group);
    this.groupOpen.set(true);
  }

  protected editTerm(term: PaymentTermDto | null): void {
    this.term.set(term);
    this.termOpen.set(true);
  }

  private async removeGroup(g: PartnerGroupDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'partners.groups.deleteTitle', messageKey: 'partners.groups.deleteText', params: { name: this.i18n.name(g) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removeGroup(g.id);
      this.notify.success('partners.groups.deleted', { name: this.i18n.name(g) });
      void this.groups.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private async removeTerm(t: PaymentTermDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'partners.terms.deleteTitle', messageKey: 'partners.terms.deleteText', params: { name: this.i18n.name(t) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removePaymentTerm(t.id);
      this.notify.success('partners.terms.deleted', { name: this.i18n.name(t) });
      void this.terms.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
