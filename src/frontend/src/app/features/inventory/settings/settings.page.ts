import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { CostingMethod, IntegrityIssue, InventorySettingsDto, TransitShortageMode } from '../../../core/api/api-inventory.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { Page } from '../../../shared/ui/page';
import { MkSwitch } from '../../../shared/ui/switch';
import { INVENTORY_MODULE } from '../inventory.access';

interface SetupLink {
  url: string;
  icon: IconName;
  key: string;
  permission: string;
}

const LINKS: SetupLink[] = [
  { url: '/inventory/settings/warehouses', icon: 'warehouse', key: 'warehouses', permission: 'inv.warehouses.view' },
  { url: '/inventory/settings/units', icon: 'ruler', key: 'units', permission: 'inv.units.view' },
  { url: '/inventory/settings/categories', icon: 'folder-tree', key: 'categories', permission: 'inv.categories.view' },
  { url: '/inventory/settings/groups', icon: 'shapes', key: 'groups', permission: 'inv.categories.view' },
  { url: '/inventory/settings/brands', icon: 'tag', key: 'brands', permission: 'inv.categories.view' },
  { url: '/inventory/settings/barcodes', icon: 'barcode', key: 'barcodes', permission: 'inv.setup.view' },
  { url: '/inventory/settings/label-templates', icon: 'tags', key: 'labels', permission: 'inv.labels.view' },
];

/**
 * The inventory settings of a company (P9–P10): its costing method (locked once it has movements), whether stock may go below zero,
 * the expiry alert's lead days, whether scrap needs an approval, and what a transfer's closing receipt does with what never arrived.
 * Below, the module's other setup screens, and the check of the stock tables against the ledger.
 */
@Component({
  selector: 'mk-inv-settings-page',
  imports: [ReactiveFormsModule, NgTemplateOutlet, RouterLink, Page, TranslatePipe, QuantityPipe, CanDirective, SettingsPage, FormSection, Field, EnterNext, MkNumberInput, MkRadioGroup, MkSelect, MkSwitch, MkButton, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (canSetup) {
    <mk-settings-page [settings]="settings" [title]="'inventory.settings.title' | t" [subtitle]="'inventory.settings.hint' | t">
      <ng-container mkSettingsActions>
        @if (companyOptions().length > 1) {
          <mk-select class="company" inputId="settings-company" [options]="companyOptions()" [value]="companyId()" (valueChange)="setCompany($any($event))" [ariaLabel]="'report.company' | t" />
        }
      </ng-container>
      <form [formGroup]="form" mkEnterNext (ngSubmit)="settings.save()" novalidate>
        <mk-form-section [title]="'inventory.settings.costing' | t" [description]="'inventory.settings.costingHint' | t">
          <mk-field for="s-method" [label]="'inventory.settings.method' | t">
            <mk-radio-group inputId="s-method" formControlName="costingMethod" appearance="segmented" [options]="methods()" [ariaLabel]="'inventory.settings.method' | t" />
          </mk-field>
        </mk-form-section>
        <mk-form-section [title]="'inventory.settings.stock' | t">
          <mk-switch class="wide" formControlName="allowNegativeStock" [label]="'inventory.settings.negative' | t" />
          <p class="hint wide">{{ 'inventory.settings.negativeHint' | t }}</p>
          <mk-switch class="wide" formControlName="scrapRequiresApproval" [label]="'inventory.settings.scrapApproval' | t" />
          <p class="hint wide">{{ 'inventory.settings.scrapApprovalHint' | t }}</p>
          <mk-field for="s-days" [label]="'inventory.settings.alertDays' | t" [hint]="'inventory.settings.alertDaysHint' | t" [control]="form.controls.expiryAlertDays">
            <mk-number-input inputId="s-days" formControlName="expiryAlertDays" [min]="0" [max]="3650" showButtons />
          </mk-field>
          <mk-field for="s-shortage" [label]="'inventory.settings.shortageLabel' | t" [hint]="'inventory.settings.shortageHint.' + form.controls.transitShortage.value | t">
            <mk-select inputId="s-shortage" formControlName="transitShortage" [options]="shortages()" />
          </mk-field>
        </mk-form-section>
      </form>

      <ng-container [ngTemplateOutlet]="setupLinks" />

      <section *mkCan="'inv.setup.view'; module: module" class="panel" aria-labelledby="inv-integrity">
        <h2 id="inv-integrity"><mk-icon name="shield" [size]="18" />{{ 'inventory.settings.integrity' | t }}</h2>
        <p class="hint">{{ 'inventory.settings.integrityHint' | t }}</p>
        <div class="row">
          <button type="button" mkButton="outlined" [loading]="checking()" (click)="check()"><mk-icon name="list-check" />{{ 'inventory.settings.check' | t }}</button>
          <button *mkCan="'inv.setup.edit'; module: module" type="button" mkButton="outlined" [loading]="rebuilding()" (click)="rebuild()"><mk-icon name="refresh" />{{ 'inventory.settings.rebuild' | t }}</button>
          @if (issues(); as list) {
            @if (list.length === 0) {
              <mk-badge tone="success"><mk-icon name="check" [size]="14" />{{ 'inventory.settings.clean' | t }}</mk-badge>
            } @else {
              <mk-badge tone="danger">{{ 'inventory.settings.issues' | t: { count: list.length } }}</mk-badge>
            }
          }
        </div>
        @if (issues()?.length) {
          <ul class="issues">
            @for (issue of issues()!.slice(0, 20); track $index) {
              <li><bdi dir="ltr">{{ issue.table }}</bdi> · <bdi dir="ltr">{{ issue.itemId }}</bdi> · {{ 'inventory.settings.ledgerDerived' | t }} <bdi dir="ltr" class="mk-num">{{ issue.ledger | mkQty }} / {{ issue.derived | mkQty }}</bdi></li>
            }
          </ul>
        }
      </section>
    </mk-settings-page>
    } @else {
      <mk-page [title]="'inventory.settings.setupTitle' | t" [subtitle]="'inventory.settings.setupHint' | t">
        <ng-container [ngTemplateOutlet]="setupLinks" />
      </mk-page>
    }
    <ng-template #setupLinks>
      <section class="links" [attr.aria-label]="'inventory.settings.more' | t">
        @for (link of links; track link.key) {
          <a *mkCan="link.permission; module: module" class="tile" [routerLink]="link.url">
            <mk-icon [name]="link.icon" [size]="22" />
            <span class="tile-text"><span class="tile-title">{{ 'inventory.settings.links.' + link.key | t }}</span><span class="tile-hint">{{ 'inventory.settings.linkHints.' + link.key | t }}</span></span>
            <mk-icon name="chevron-left" [size]="18" class="go" />
          </a>
        }
      </section>
    </ng-template>
  `,
  styles: `
    .company { min-inline-size: 200px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); }
    .tile { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .tile-text { display: grid; flex: 1; gap: 2px; min-inline-size: 0; }
    .tile-title { font: var(--mk-title-s); }
    .tile-hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    :host-context([dir='ltr']) .go { transform: scaleX(-1); }
    .panel { display: grid; gap: 10px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .issues { margin: 0; padding-inline-start: 18px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class InventorySettingsPage {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);

  protected readonly module = INVENTORY_MODULE;
  protected readonly links = LINKS;
  /** The settings themselves need the setup permission; the other setup screens their own. */
  protected readonly canSetup = this.session.can('inv.setup.view', INVENTORY_MODULE);
  protected readonly companyId = signal<string | null>(null);
  protected readonly checking = signal(false);
  protected readonly rebuilding = signal(false);
  protected readonly issues = signal<IntegrityIssue[] | null>(null);
  protected readonly companyOptions = computed(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly methods = computed(() => (['Average', 'Fifo'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.settings.methods.${value}`) })));
  protected readonly shortages = computed(() => (['WriteOff', 'MoveToDamaged'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.settings.shortage.${value}`) })));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    costingMethod: ['Average' as CostingMethod],
    allowNegativeStock: [false],
    expiryAlertDays: [30 as number | null, [Validators.required, Validators.min(0), Validators.max(3650)]],
    scrapRequiresApproval: [true],
    transitShortage: ['WriteOff' as TransitShortageMode],
  });

  private company(): string {
    return this.companyId() ?? this.branches.company()?.id ?? '';
  }

  protected readonly settings = settingsForm<InventorySettingsDto>(this.form, {
    load: () => (this.canSetup ? this.api.settings(this.company()) : new Promise<InventorySettingsDto>(() => undefined)),
    apply: (s) => this.form.reset({ costingMethod: s.costingMethod, allowNegativeStock: s.allowNegativeStock, expiryAlertDays: s.expiryAlertDays, scrapRequiresApproval: s.scrapRequiresApproval, transitShortage: s.transitShortage }),
    save: () => {
      const v = this.form.getRawValue();
      return this.api.saveSettings(this.company(), { ...v, expiryAlertDays: v.expiryAlertDays ?? 30 });
    },
    canEdit: () => this.session.can('inv.setup.edit', INVENTORY_MODULE),
  });

  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  protected async setCompany(id: string): Promise<void> {
    if (this.settings.hasUnsavedChanges() && !(await this.confirm.ask({ titleKey: 'unsaved.title', messageKey: 'unsaved.message', acceptKey: 'unsaved.leave', danger: true }))) return;
    this.companyId.set(id);
    await this.settings.load();
  }

  protected async check(): Promise<void> {
    this.checking.set(true);
    try {
      this.issues.set(await this.api.checkIntegrity());
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.checking.set(false);
    }
  }

  protected async rebuild(): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.settings.rebuildTitle', messageKey: 'inventory.settings.rebuildMessage', acceptKey: 'inventory.settings.rebuild' }))) return;
    this.rebuilding.set(true);
    try {
      const result = await this.api.rebuildIntegrity();
      this.issues.set(result.issues);
      this.notify.success('inventory.settings.rebuilt', { count: result.items });
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.rebuilding.set(false);
    }
  }
}
