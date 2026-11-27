import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { BatchDto, SerialInfo } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { INVENTORY_MODULE } from '../inventory.access';
import { InvNames } from '../shared/inv-names';
import { expiryState } from '../shared/tracking';

/**
 * A batch (P9): its dates (a wrong date is corrected here; the ledger does not change), where it is now, and links to its movements and
 * its traceability report (vendors and customers, for a recall).
 */
@Component({
  selector: 'mk-inv-batch-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, QuantityPipe, Page, FormLayout, FormSection, Field, MkInput, MkDatePicker, MkButton, Badge, Icon, SaveBar, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      <ng-container mkActions>
        @if (batch(); as b) {
          @if (canTrace()) {
            <a mkButton="outlined" routerLink="/inventory/reports/traceability" [queryParams]="{ itemId: b.itemId, batch: b.number }"><mk-icon name="route" />{{ 'inventory.reports.trace.title' | t }}</a>
          }
          @if (canLabel()) {
            <a mkButton="outlined" routerLink="/inventory/labels" [queryParams]="{ items: b.itemId, batch: b.number }"><mk-icon name="tags" />{{ 'inventory.labels.print' | t }}</a>
          }
        }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="240px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          @if (batch(); as b) {
            <mk-form-layout>
              <section class="facts">
                <a [routerLink]="['/inventory/items', b.itemId]" class="link"><bdi dir="ltr">{{ names.itemCode(b.itemId) }}</bdi> · {{ names.itemName(b.itemId) }}</a>
                <span>{{ 'inventory.fields.onHand' | t }} <bdi dir="ltr" class="mk-num strong">{{ b.onHand | mkQty }}</bdi> {{ names.unitName(b.itemId, null) }}</span>
                @if (state$() === 'expired') {
                  <mk-badge tone="danger">{{ 'inventory.tracking.expired' | t }}</mk-badge>
                } @else if (state$() === 'soon') {
                  <mk-badge tone="warning">{{ 'inventory.tracking.soon' | t }}</mk-badge>
                }
              </section>
              <form [formGroup]="form" (ngSubmit)="save()" novalidate>
                <mk-form-section [title]="'inventory.batches.dates' | t" [description]="'inventory.batches.datesHint' | t">
                  <mk-field for="b-production" [label]="'inventory.tracking.production' | t" [control]="form.controls.productionDate">
                    <mk-date-picker inputId="b-production" formControlName="productionDate" [readonly]="!canEdit()" />
                  </mk-field>
                  <mk-field for="b-expiry" [label]="'inventory.tracking.expiry' | t" [control]="form.controls.expiryDate">
                    <mk-date-picker inputId="b-expiry" formControlName="expiryDate" [readonly]="!canEdit()" />
                  </mk-field>
                  <mk-field for="b-vendor" [label]="'inventory.batches.vendorNumber' | t" [control]="form.controls.vendorBatchNumber">
                    <input mkInput id="b-vendor" formControlName="vendorBatchNumber" dir="ltr" [readonly]="!canEdit()" />
                  </mk-field>
                  <mk-field for="b-notes" class="wide" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes">
                    <textarea mkInput autosize id="b-notes" formControlName="notes" rows="2" dir="auto" [readonly]="!canEdit()"></textarea>
                  </mk-field>
                </mk-form-section>
              </form>
              <section class="panel">
                <h2>{{ 'inventory.batches.where' | t }}</h2>
                <ul class="list">
                  @for (s of b.stock; track s.locationId) {
                    <li><span>{{ names.warehouseName(s.warehouseId) }}</span><bdi dir="ltr" class="muted">{{ names.locationCode(s.locationId) }}</bdi><bdi dir="ltr" class="mk-num strong end">{{ s.quantity | mkQty }}</bdi></li>
                  } @empty {
                    <li class="muted">{{ 'inventory.batches.nowhere' | t }}</li>
                  }
                </ul>
              </section>
            </mk-form-layout>
            <mk-save-bar [visible]="canEdit() && (dirty.count() > 0 || status() !== 'idle')" [dirty]="dirty.count()" [status]="status()" [error]="saveError()" [failures]="failures()" (save)="save()" (discard)="show(b)" />
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .facts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; font: var(--mk-body-m); }
    .link { color: var(--mk-primary); text-decoration: none; font: var(--mk-title-s); }
    .strong { font-weight: 700; }
    .panel { display: grid; gap: 10px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .list li { display: flex; gap: 12px; align-items: center; padding-block: 6px; border-block-end: 1px solid var(--mk-outline-variant); }
    .muted { color: var(--mk-on-surface-variant); }
    .end { margin-inline-start: auto; }
  `,
})
export class BatchPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);
  protected readonly names = inject(InvNames);

  readonly id = input.required<string>();
  protected readonly batch = signal<BatchDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    productionDate: [null as string | null],
    expiryDate: [null as string | null],
    vendorBatchNumber: ['', Validators.maxLength(60)],
    notes: ['', Validators.maxLength(500)],
  });
  protected readonly dirty = dirtyCounter(this.form);

  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.batch() ? 'content' : 'loading'));
  protected readonly title = computed(() => (this.batch() ? this.i18n.t('inventory.batches.title', { number: this.batch()!.number }) : null));
  protected readonly canEdit = computed(() => this.session.can('inv.items.edit', INVENTORY_MODULE));
  protected readonly canTrace = computed(() => this.session.can('inv.reports.view', INVENTORY_MODULE));
  protected readonly canLabel = computed(() => this.session.can('inv.labels.print', INVENTORY_MODULE));
  protected readonly state$ = computed(() => expiryState(this.batch()?.expiryDate, todayIso()));

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  ngOnInit(): void {
    void this.load();
  }

  hasUnsavedChanges = (): boolean => this.canEdit() && this.dirty.count() > 0;

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const batch = await this.api.batch(this.id());
      await Promise.all([this.names.loadItems([batch.itemId]), this.names.loadWarehouses()]);
      this.show(batch);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected show(batch: BatchDto): void {
    this.batch.set(batch);
    this.form.reset({ productionDate: batch.productionDate, expiryDate: batch.expiryDate, vendorBatchNumber: batch.vendorBatchNumber ?? '', notes: batch.notes ?? '' });
    this.dirty.markPristine();
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    const v = this.form.getRawValue();
    if (v.productionDate && v.expiryDate && v.expiryDate < v.productionDate) {
      this.form.controls.expiryDate.setErrors({ server: 'INV_BATCH_DATES' });
      this.form.controls.expiryDate.markAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    this.status.set('loading');
    try {
      const saved = await this.api.updateBatch(this.id(), { productionDate: v.productionDate, expiryDate: v.expiryDate, vendorBatchNumber: v.vendorBatchNumber.trim() || null, notes: v.notes.trim() || null });
      this.show(saved);
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1200);
      this.notify.success('inventory.batches.saved');
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }
}

/** A serial number (P9): where it is, when it came and left, and its traceability. */
@Component({
  selector: 'mk-inv-serial-page',
  imports: [RouterLink, TranslatePipe, DatePipe, Page, MkButton, Badge, Icon, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      @if (serial(); as s) {
        <a mkActions mkButton="outlined" routerLink="/inventory/reports/traceability" [queryParams]="{ itemId: s.itemId, serial: s.number }"><mk-icon name="route" />{{ 'inventory.reports.trace.title' | t }}</a>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="160px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          @if (serial(); as s) {
            <section class="panel">
              <a [routerLink]="['/inventory/items', s.itemId]" class="link"><bdi dir="ltr">{{ names.itemCode(s.itemId) }}</bdi> · {{ names.itemName(s.itemId) }}</a>
              <dl class="facts">
                <div><dt>{{ 'common.status' | t }}</dt><dd><mk-badge [tone]="s.status === 'InStock' ? 'success' : 'neutral'">{{ 'inventory.stock.serialStatus.' + s.status | t }}</mk-badge></dd></div>
                <div><dt>{{ 'inventory.fields.warehouse' | t }}</dt><dd>{{ names.warehouseName(s.warehouseId) || '—' }}</dd></div>
                <div><dt>{{ 'inventory.fields.location' | t }}</dt><dd><bdi dir="ltr">{{ names.locationCode(s.locationId) || '—' }}</bdi></dd></div>
                <div><dt>{{ 'inventory.stock.receivedOn' | t }}</dt><dd>{{ (s.receivedOn | mkDate) || '—' }}</dd></div>
                <div><dt>{{ 'inventory.stock.issuedOn' | t }}</dt><dd>{{ (s.issuedOn | mkDate) || '—' }}</dd></div>
              </dl>
            </section>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .panel { display: grid; gap: 14px; max-inline-size: 720px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .link { color: var(--mk-primary); text-decoration: none; font: var(--mk-title-s); }
    .facts { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); margin: 0; }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-body-l); }
  `,
})
export class SerialPage implements OnInit {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  protected readonly names = inject(InvNames);

  readonly id = input.required<string>();
  protected readonly serial = signal<SerialInfo | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.serial() ? 'content' : 'loading'));
  protected readonly title = computed(() => (this.serial() ? this.i18n.t('inventory.serials.title', { number: this.serial()!.number }) : null));

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const serial = await this.api.serial(this.id());
      await Promise.all([this.names.loadItems([serial.itemId]), this.names.loadWarehouses()]);
      this.serial.set(serial);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }
}
