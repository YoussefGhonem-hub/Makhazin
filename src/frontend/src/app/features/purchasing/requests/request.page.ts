import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { RequestDto, RequestLineDto, SaveRequestBody } from '../../../core/api/api-purchasing.types';
import type { ItemDto } from '../../../core/api/api-inventory.types';
import { DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn, LineItemEvent } from '../../../shared/lines/line-editor.types';
import { DimensionPicker, PartnerPicker, WarehousePicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { MkTooltip } from '../../../shared/ui/tooltip';
import { PU_LINKS, PU_TYPES, PURCHASING, PURCHASING_MODULE } from '../purchasing.access';
import { PuDocShell, PuDocumentPage, todayIso } from '../shared/pu-document';
import { RequestCopyDialog } from './request-copy-dialog';

export type RequestLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  suggestedVendorId: FormControl<string | null>;
  warehouseId: FormControl<string | null>;
  neededBy: FormControl<string | null>;
  estimatedUnitPrice: FormControl<number | null>;
}>;

export function requestLineForm(l: Partial<RequestLineDto> = {}): RequestLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    itemId: new FormControl<string | null>(l.itemId ?? null),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    unitId: new FormControl<string | null>(l.unitId ?? null),
    quantity: new FormControl<number | null>(l.quantity ?? null, [Validators.min(0)]),
    suggestedVendorId: new FormControl<string | null>(l.suggestedVendorId ?? null),
    warehouseId: new FormControl<string | null>(l.warehouseId ?? null),
    neededBy: new FormControl<string | null>(l.neededBy ?? null),
    estimatedUnitPrice: new FormControl<number | null>(l.estimatedUnitPrice ?? null, [Validators.min(0)]),
  });
}

/** A request line worth saving: an item or a description of the need, with a quantity. */
export function isRequestLineBlank(line: RequestLineForm): boolean {
  const v = line.getRawValue();
  return !v.itemId && !v.description.trim() && !v.quantity;
}

/**
 * A purchase request (SPEC §6 step 1, `/purchasing/requests/:id`): any department asks for items
 * or free-text needs with a quantity, a warehouse, the date needed and a suggested vendor.
 * Replenishment suggestions (P10, turned into requests on the inventory screens) show where they
 * came from. A released request becomes an RFQ to several vendors or an order for one, up to what
 * remains of each line.
 */
@Component({
  selector: 'mk-pu-request-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    CanDirective,
    PuDocShell,
    LineEditor,
    LineCell,
    FormSection,
    EnterNext,
    Field,
    MkInput,
    MkSelect,
    MkDatePicker,
    MkButton,
    MkTooltip,
    Badge,
    Icon,
    PartnerPicker,
    WarehousePicker,
    DimensionPicker,
    RequestCopyDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      @if (released()) {
        <ng-container puActions>
          <button *mkCan="rfqCreate; module: module" type="button" mkButton="tonal" (click)="copy('rfq')"><mk-icon name="file-search" />{{ 'purchasing.request.toRfq' | t }}</button>
          <button *mkCan="orderCreate; module: module" type="button" mkButton="tonal" (click)="copy('order')"><mk-icon name="file-plus" />{{ 'purchasing.request.toOrder' | t }}</button>
        </ng-container>
      }
      <ng-container puSmart>
        @if (doc()?.origin === 'Replenishment') {
          <a class="origin" [routerLink]="replenishment"><mk-icon name="refresh" [size]="16" />{{ 'purchasing.request.fromReplenishment' | t }}</a>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.request.header' | t" [description]="'purchasing.request.help' | t">
          <mk-field for="pr-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="pr-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="pr-branch" [label]="'purchasing.fields.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="pr-branch" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
          <mk-field for="pr-warehouse" [label]="'purchasing.fields.warehouse' | t" [control]="form.controls.warehouseId">
            <mk-warehouse-picker inputId="pr-warehouse" formControlName="warehouseId" [companyId]="companyId()" [branchId]="form.controls.branchId.value" [readonly]="!editable()" clearable />
          </mk-field>
          <mk-field for="pr-needed" [label]="'purchasing.fields.neededBy' | t" [control]="form.controls.neededBy">
            <mk-date-picker inputId="pr-needed" formControlName="neededBy" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="pr-cost-center" [label]="'purchasing.fields.costCenter' | t" [control]="form.controls.costCenterId">
            <mk-dimension-picker inputId="pr-cost-center" kind="CostCenter" formControlName="costCenterId" [companyId]="companyId()" [readonly]="!editable()" clearable />
          </mk-field>
          <mk-field for="pr-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="pr-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="pr-description" class="wide" [label]="'purchasing.fields.description' | t" [control]="form.controls.description">
            <input mkInput id="pr-description" formControlName="description" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="pr-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="pr-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
          </mk-field>
        </mk-form-section>
      </form>

      <mk-line-editor
        puLines
        [lines]="form.controls.lines"
        [columns]="columns()"
        [newLine]="newLine"
        [isBlank]="isBlank"
        [context]="{ companyId: companyId(), branchId: form.controls.branchId.value, date: form.controls.documentDate.value }"
        [onItem]="fillItem"
        [serverErrors]="serverErrors()"
        [records]="doc()?.lines ?? null"
        [readonly]="!editable()"
      >
        <ng-template mkLineCell="suggestedVendorId" let-line let-index="index" let-readonly="readonly">
          <mk-partner-picker [formControl]="line.controls.suggestedVendorId" role="Vendor" [readonly]="readonly" [ariaLabel]="('purchasing.fields.suggestedVendor' | t) + ' ' + (index + 1)" clearable />
        </ng-template>
        <ng-template mkLineCell="neededBy" let-line let-index="index" let-readonly="readonly">
          @if (readonly) {
            <span>{{ line.controls.neededBy.value ? (line.controls.neededBy.value | mkDate) : '—' }}</span>
          } @else {
            <mk-date-picker [formControl]="line.controls.neededBy" [ariaLabel]="('purchasing.fields.neededBy' | t) + ' ' + (index + 1)" />
          }
        </ng-template>
        <ng-template mkLineCell="source" let-line let-index="index">
          @if (suggestion(line.controls.id.value)) {
            <a [routerLink]="replenishment" class="suggestion" [mkTooltip]="'purchasing.request.suggestionHint' | t">
              <mk-badge tone="info"><mk-icon name="refresh" [size]="12" />{{ 'purchasing.request.suggestion' | t }}</mk-badge>
            </a>
          }
        </ng-template>
      </mk-line-editor>

      <div puTotals class="summary mk-panel">
        <div><span>{{ 'purchasing.request.totalQuantity' | t }}</span><bdi dir="ltr" class="mk-num">{{ totalQuantity() }}</bdi></div>
      </div>
    </mk-pu-doc-shell>

    @if (doc(); as d) {
      <mk-pu-request-copy-dialog [(visible)]="copying" [target]="copyTarget()" [requestId]="d.id" [suggestedVendors]="suggestedVendors()" (created)="openCopy($event)" />
    }
  `,
  styles: `
    :host { display: block; }
    .origin { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; background: var(--mk-info); color: var(--mk-on-info); font: var(--mk-label-l); text-decoration: none; }
    .origin:focus-visible, .suggestion:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .suggestion { text-decoration: none; }
    .summary { display: grid; gap: 6px; padding: 12px 16px; border-radius: var(--mk-card-radius); font: var(--mk-body-m); }
    .summary div { display: flex; justify-content: space-between; gap: 12px; }
  `,
})
export class RequestPage extends PuDocumentPage<RequestDto, SaveRequestBody> {
  readonly type = PU_TYPES.request;
  protected readonly module = PURCHASING_MODULE;
  protected readonly rfqCreate = `${PURCHASING.rfqs}.create`;
  protected readonly orderCreate = `${PURCHASING.orders}.create`;
  protected readonly replenishment = PU_LINKS.replenishment;
  protected readonly copying = signal(false);
  protected readonly copyTarget = signal<'rfq' | 'order'>('rfq');

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    warehouseId: [null as string | null],
    neededBy: [null as string | null],
    costCenterId: [null as string | null],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<RequestLineForm>([requestLineForm()]),
  });

  protected readonly released = computed(() => this.status() === 'Posted' && !this.doc()?.reversalOfId);
  protected readonly companyId = computed(() => this.context.company()?.id ?? null);
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.context.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));
  protected readonly totalQuantity = computed(() => {
    this.tick();
    return this.form.controls.lines.getRawValue().reduce((sum, l) => sum + (l.quantity ?? 0), 0);
  });
  protected readonly suggestedVendors = computed(() => [...new Set((this.doc()?.lines ?? []).map((l) => l.suggestedVendorId).filter((v): v is string => !!v))]);

  protected readonly columns = computed<LineColumn<RequestLineForm>[]>(() => {
    const columns: LineColumn<RequestLineForm>[] = [
      { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '200px', purpose: 'purchase', mobile: 'main' },
      { field: 'description', headerKey: 'lines.description', kind: 'text' },
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '112px' },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, total: true },
      { field: 'suggestedVendorId', headerKey: 'purchasing.fields.suggestedVendor', kind: 'custom', width: '200px' },
      { field: 'warehouseId', headerKey: 'lines.warehouse', kind: 'warehouse', width: '160px' },
      { field: 'neededBy', headerKey: 'purchasing.fields.neededBy', kind: 'custom', width: '150px' },
      { field: 'estimatedUnitPrice', headerKey: 'purchasing.request.estimatedPrice', kind: 'money', width: '120px', min: 0, sensitive: SENSITIVE.viewPurchasePrice },
    ];
    if (this.doc()?.lines.some((l) => l.suggestionId)) columns.push({ field: 'source', headerKey: 'purchasing.request.source', kind: 'custom', width: '130px', readonly: true });
    if (this.status() === 'Posted') {
      columns.push({ field: 'remaining', headerKey: 'purchasing.request.remaining', kind: 'computed', format: 'quantity', width: '110px', value: (line) => this.line(line.controls.id.value)?.remaining ?? null });
    }
    return columns;
  });

  protected readonly newLine = () => requestLineForm({ warehouseId: this.form.controls.warehouseId.value, neededBy: this.form.controls.neededBy.value });
  protected readonly isBlank = isRequestLineBlank;

  /** An item chosen on a line: its purchase unit and name. */
  protected readonly fillItem = (event: LineItemEvent<RequestLineForm>) => {
    const item: ItemDto = event.item;
    const c = event.line.controls;
    c.unitId.setValue(event.scan?.unitId ?? item.purchaseUnitId ?? item.baseUnitId);
    if (event.scan?.quantity || !c.quantity.value) c.quantity.setValue(event.scan?.quantity ?? 1);
    if (!c.description.value) c.description.setValue(this.i18n.name(item));
  };

  constructor() {
    super();
    this.init(this.form);
  }

  protected line(id: string | null): RequestLineDto | undefined {
    return id ? this.doc()?.lines.find((l) => l.id === id) : undefined;
  }

  protected suggestion(id: string | null): boolean {
    return !!this.line(id)?.suggestionId;
  }

  protected fetch(id: string) {
    return this.api.request(id);
  }

  protected create(body: SaveRequestBody) {
    return this.api.createRequest(body);
  }

  protected update(id: string, body: SaveRequestBody) {
    return this.api.updateRequest(id, body);
  }

  protected startNew(): void {
    this.form.reset({ documentDate: todayIso(), branchId: this.context.branch()?.id ?? '', warehouseId: null, neededBy: null, costCenterId: null, reference: '', description: '', notes: '' });
    this.form.setControl('lines', new FormArray<RequestLineForm>([requestLineForm()]));
  }

  protected apply(doc: RequestDto): void {
    this.form.reset({
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      warehouseId: doc.warehouseId,
      neededBy: doc.neededBy,
      costCenterId: doc.costCenterId,
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('lines', new FormArray<RequestLineForm>(doc.lines.map((l) => requestLineForm(l))));
  }

  protected override check(): string | null {
    return this.form.controls.lines.controls.some((l) => !isRequestLineBlank(l)) ? null : this.i18n.t('purchasing.doc.needLines');
  }

  protected body(): SaveRequestBody {
    const v = this.form.getRawValue();
    const prices = this.prices();
    return {
      documentDate: v.documentDate,
      branchId: v.branchId,
      warehouseId: v.warehouseId,
      neededBy: v.neededBy,
      costCenterId: v.costCenterId,
      reference: v.reference.trim() || null,
      description: v.description.trim() || null,
      notes: v.notes.trim() || null,
      // Without "view purchase price" no estimate is sent: the server keeps the stored one.
      lines: this.form.controls.lines.controls
        .filter((l) => !isRequestLineBlank(l))
        .map((l) => {
          const x = l.getRawValue();
          return {
            id: x.id,
            itemId: x.itemId,
            description: x.description.trim() || null,
            unitId: x.unitId,
            quantity: x.quantity ?? 0,
            suggestedVendorId: x.suggestedVendorId,
            warehouseId: x.warehouseId,
            neededBy: x.neededBy,
            estimatedUnitPrice: prices ? x.estimatedUnitPrice : null,
          };
        }),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }

  protected copy(target: 'rfq' | 'order'): void {
    this.copyTarget.set(target);
    this.copying.set(true);
  }

  protected openCopy(id: string): void {
    this.openDocument(this.copyTarget() === 'rfq' ? PU_TYPES.rfq.route : PU_TYPES.order.route, id);
  }
}
