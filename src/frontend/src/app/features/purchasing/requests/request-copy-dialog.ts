import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { PuRemainingLine } from '../../../core/api/api-purchasing.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CurrencyPicker, PartnerPicker, WarehousePicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { docSearch, vendorSearch } from '../shared/doc-search';
import { PuNames } from '../shared/pu-names';
import { todayIso } from '../shared/pu-document';

/** The request lines still open (requested − taken by RFQs and orders). */
export function openLines(lines: readonly PuRemainingLine[]): PuRemainingLine[] {
  return lines.filter((l) => l.remaining > 0);
}

/**
 * Copy From a released purchase request (SPEC §6: "each step is copied from the one before it"):
 * an RFQ draft to several vendors, or a purchase order draft for one vendor priced from its price
 * list. Only what remains of each line is copied, so a request is consumed once. From an order
 * page the request is picked here.
 */
@Component({
  selector: 'mk-pu-request-copy-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkSelect, Field, Icon, Skeleton, PartnerPicker, CurrencyPicker, WarehousePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="(target() === 'rfq' ? 'purchasing.requestCopy.titleRfq' : 'purchasing.requestCopy.titleOrder') | t" width="38rem">
      <form id="pu-request-copy" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <p class="hint">{{ (target() === 'rfq' ? 'purchasing.requestCopy.hintRfq' : 'purchasing.requestCopy.hintOrder') | t }}</p>
        @if (!requestId()) {
          <mk-field for="pu-copy-request" [label]="'purchasing.types.request' | t" [control]="form.controls.requestId" required>
            <mk-select inputId="pu-copy-request" formControlName="requestId" [search]="searchRequests" [placeholder]="'purchasing.requestCopy.pickRequest' | t" />
          </mk-field>
        }
        @if (target() === 'rfq') {
          <mk-field for="pu-copy-vendors" [label]="'purchasing.rfq.vendors' | t" [hint]="'purchasing.requestCopy.vendorsHint' | t">
            <mk-select inputId="pu-copy-vendors" formControlName="vendorIds" multiple [search]="searchVendors" [placeholder]="'purchasing.rfq.addVendors' | t" />
          </mk-field>
        } @else {
          <mk-field for="pu-copy-vendor" [label]="'purchasing.fields.vendor' | t" [control]="form.controls.vendorId" required>
            <mk-partner-picker inputId="pu-copy-vendor" formControlName="vendorId" role="Vendor" />
          </mk-field>
        }
        <div class="pair">
          <mk-field for="pu-copy-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="pu-copy-date" formControlName="documentDate" [clearable]="false" />
          </mk-field>
          @if (target() === 'rfq') {
            <mk-field for="pu-copy-due" [label]="'purchasing.fields.responseDueDate' | t">
              <mk-date-picker inputId="pu-copy-due" formControlName="responseDueDate" />
            </mk-field>
          } @else {
            <mk-field for="pu-copy-currency" [label]="'purchasing.fields.currency' | t" [hint]="'purchasing.requestCopy.currencyHint' | t">
              <mk-currency-picker inputId="pu-copy-currency" formControlName="currencyCode" clearable />
            </mk-field>
            <mk-field for="pu-copy-warehouse" [label]="'purchasing.fields.warehouse' | t">
              <mk-warehouse-picker inputId="pu-copy-warehouse" formControlName="warehouseId" [companyId]="companyId()" clearable />
            </mk-field>
            <mk-field for="pu-copy-expected" [label]="'purchasing.fields.expectedDate' | t">
              <mk-date-picker inputId="pu-copy-expected" formControlName="expectedDate" />
            </mk-field>
          }
        </div>
        @if (requestId()) {
          @if (loading()) {
            <mk-skeleton height="80px" radius="14px" />
          } @else if (open().length === 0) {
            <p class="empty">{{ 'purchasing.requestCopy.nothingLeft' | t }}</p>
          } @else {
            <ul class="lines" [attr.aria-label]="'purchasing.requestCopy.lines' | t">
              @for (line of open(); track line.lineId) {
                <li>
                  <span dir="auto">{{ line.itemId ? names.item(line.itemId) : line.description }}</span>
                  <bdi dir="ltr" class="mk-num">{{ line.remaining | mkQty }} {{ names.unit(line.itemId, line.unitId) }}</bdi>
                </li>
              }
            </ul>
          }
        }
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-request-copy" mkButton="filled" [loading]="saving()" [disabled]="!!requestId() && !loading() && open().length === 0">
          <mk-icon [name]="target() === 'rfq' ? 'file-search' : 'file-plus'" />{{ (target() === 'rfq' ? 'purchasing.requestCopy.createRfq' : 'purchasing.requestCopy.createOrder') | t }}
        </button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
    .hint, .empty { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .lines { display: grid; gap: 4px; margin: 0; padding: 8px 12px; list-style: none; border-radius: var(--mk-field-radius); background: var(--mk-surface-container); max-block-size: 180px; overflow: auto; }
    .lines li { display: flex; justify-content: space-between; gap: 12px; font: var(--mk-body-m); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class RequestCopyDialog {
  private readonly api = inject(PurchasingApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly context = inject(BranchContext);
  protected readonly names = inject(PuNames);

  readonly visible = model(false);
  readonly target = input<'rfq' | 'order'>('rfq');
  /** The request to copy; without one the user picks a released request. */
  readonly requestId = input<string | null>(null);
  /** Vendors suggested on the request's lines (the RFQ's default vendors). */
  readonly suggestedVendors = input<string[]>([]);
  readonly created = output<string>();

  protected readonly saving = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly remaining = signal<PuRemainingLine[]>([]);
  protected readonly open = computed(() => openLines(this.remaining()));
  protected readonly companyId = computed(() => this.context.company()?.id ?? null);
  protected readonly searchRequests = docSearch('pu.requests');
  protected readonly searchVendors = vendorSearch();
  protected readonly form = inject(FormBuilder).nonNullable.group({
    requestId: [''],
    vendorIds: [[] as string[]],
    vendorId: [null as string | null],
    documentDate: [todayIso(), Validators.required],
    responseDueDate: [null as string | null],
    currencyCode: [null as string | null],
    warehouseId: [null as string | null],
    expectedDate: [null as string | null],
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        const rfq = this.target() === 'rfq';
        this.form.reset({ requestId: this.requestId() ?? '', vendorIds: this.suggestedVendors(), vendorId: null, documentDate: todayIso(), responseDueDate: null, currencyCode: null, warehouseId: null, expectedDate: null });
        this.form.controls.requestId.setValidators(this.requestId() ? [] : [Validators.required]);
        this.form.controls.vendorId.setValidators(rfq ? [] : [Validators.required]);
        this.form.controls.requestId.updateValueAndValidity();
        this.form.controls.vendorId.updateValueAndValidity();
        this.error.set(null);
        void this.loadRemaining();
      });
    });
  }

  private async loadRemaining(): Promise<void> {
    const id = this.requestId();
    if (!id) return;
    this.loading.set(true);
    try {
      this.remaining.set(await this.api.requestRemaining(id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected async create(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const draft =
        this.target() === 'rfq'
          ? await this.api.requestToRfq(v.requestId, { documentDate: v.documentDate, vendorIds: v.vendorIds, responseDueDate: v.responseDueDate })
          : await this.api.requestToOrder(v.requestId, {
              documentDate: v.documentDate,
              vendorId: v.vendorId!,
              currencyCode: v.currencyCode,
              warehouseId: v.warehouseId,
              expectedDate: v.expectedDate,
            });
      this.notify.success('purchasing.doc.created', { number: draft.draftReference });
      this.visible.set(false);
      this.created.emit(draft.id);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
