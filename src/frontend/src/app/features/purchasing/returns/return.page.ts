import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { ReturnDto, ReturnLineDto, SaveReturnBody } from '../../../core/api/api-purchasing.types';
import { AmountPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { LineCell } from '../../../shared/lines/line-editor';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { PU_TYPES } from '../purchasing.access';
import { splitSerials } from '../receipts/receipt-lots';
import { PuDocShell, PuDocumentPage } from '../shared/pu-document';
import { FixedColumn, PuFixedLines } from '../shared/pu-fixed-lines';
import { PuJournal } from '../shared/pu-journal';

export type ReturnLineForm = FormGroup<{
  id: FormControl<string | null>;
  receiptLineId: FormControl<string>;
  itemId: FormControl<string | null>;
  unitId: FormControl<string | null>;
  description: FormControl<string>;
  quantity: FormControl<number | null>;
  batchNumber: FormControl<string>;
  serials: FormControl<string>;
}>;

function returnLineForm(l: ReturnLineDto): ReturnLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id),
    receiptLineId: new FormControl(l.receiptLineId, { nonNullable: true }),
    itemId: new FormControl<string | null>(l.itemId),
    unitId: new FormControl<string | null>(l.unitId),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    quantity: new FormControl<number | null>(l.quantity, [Validators.required, Validators.min(0)]),
    batchNumber: new FormControl(l.batchNumber ?? '', { nonNullable: true, validators: [Validators.maxLength(60)] }),
    serials: new FormControl(l.serialNumbers.join('\n'), { nonNullable: true }),
  });
}

/**
 * A purchase return (SPEC §6 returns, `/purchasing/returns/:id`), copied from a posted receipt:
 * the goods leave at their receipt cost, never more than was received and not yet returned. What
 * was not billed yet lowers the goods received not invoiced; what was billed gets a vendor debit
 * note draft when the return is posted.
 */
@Component({
  selector: 'mk-pu-return-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, AmountPipe, SensitiveDirective, PuDocShell, PuFixedLines, PuJournal, LineCell, FormSection,
    EnterNext, Field, MkInput, MkDatePicker, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      <ng-container puSmart>
        @if (doc(); as d) {
          <a class="chip" [routerLink]="[receiptRoute, d.receiptId]"><mk-icon name="package-check" [size]="16" />{{ 'purchasing.types.receipt' | t }}</a>
          @if (d.debitNoteId) {
            <a class="chip" [routerLink]="[debitNoteRoute, d.debitNoteId]"><mk-icon name="file-minus" [size]="16" />{{ 'purchasing.types.debitNote' | t }}</a>
          }
        }
      </ng-container>
      <ng-container puBanners>
        @if (editable()) {
          <p class="help"><mk-icon name="info-circle" [size]="16" />{{ 'purchasing.return.help' | t }}</p>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.return.header' | t">
          <div class="facts wide">
            <div><span>{{ 'purchasing.fields.vendor' | t }}</span><strong>{{ names.partner(doc()?.vendorId) }}</strong></div>
            <div><span>{{ 'purchasing.fields.warehouse' | t }}</span><strong>{{ names.warehouse(doc()?.warehouseId, doc()?.companyId) }}</strong></div>
            <div *mkSensitive="keys.viewCost; of: doc(); field: 'totalCostBase'">
              <span>{{ 'purchasing.return.cost' | t }}</span><strong><bdi dir="ltr" class="mk-num">{{ doc()?.totalCostBase | mkAmount: baseCurrency() }}</bdi></strong>
            </div>
          </div>
          <mk-field for="prt-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="prt-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="prt-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="prt-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="prt-reason" class="wide" [label]="'purchasing.fields.reason' | t" [control]="form.controls.reason">
            <input mkInput id="prt-reason" formControlName="reason" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="prt-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="prt-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
          </mk-field>
        </mk-form-section>
      </form>

      <mk-pu-fixed-lines puLines [lines]="form.controls.lines" [columns]="columns()" [serverErrors]="serverErrors()" [records]="doc()?.lines ?? null" [readonly]="!editable()" [currency]="baseCurrency()">
        <ng-template mkLineCell="batchNumber" let-line let-index="index" let-readonly="readonly">
          @if (readonly) {
            <bdi dir="ltr">{{ line.controls.batchNumber.value || '—' }}</bdi>
          } @else {
            <input mkInput [formControl]="line.controls.batchNumber" dir="ltr" [attr.aria-label]="('purchasing.receipt.lots.batch' | t) + ' ' + (index + 1)" />
          }
        </ng-template>
        <ng-template mkLineCell="serials" let-line let-index="index" let-readonly="readonly">
          @if (readonly) {
            <bdi dir="ltr">{{ line.controls.serials.value || '—' }}</bdi>
          } @else {
            <input mkInput [formControl]="line.controls.serials" dir="ltr" [attr.aria-label]="('purchasing.receipt.lots.serials' | t) + ' ' + (index + 1)" />
          }
        </ng-template>
      </mk-pu-fixed-lines>

      <mk-pu-journal puBelow [entries]="doc()?.ledgerEntries ?? []" [currency]="baseCurrency()" />
    </mk-pu-doc-shell>
  `,
  styles: `
    :host { display: block; }
    .help { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .chip { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface); font: var(--mk-label-l); text-decoration: none; }
    .chip:hover { background: var(--mk-hover-layer); }
    .chip:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .facts { display: flex; flex-wrap: wrap; gap: 8px 32px; }
    .facts div { display: grid; gap: 2px; }
    .facts span { color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    .facts strong { font: var(--mk-title-s); }
  `,
})
export class ReturnPage extends PuDocumentPage<ReturnDto, SaveReturnBody> {
  readonly type = PU_TYPES.return;
  protected readonly keys = SENSITIVE;
  protected readonly receiptRoute = PU_TYPES.receipt.route;
  protected readonly debitNoteRoute = PU_TYPES.debitNote.route;

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: ['', Validators.required],
    reason: ['', Validators.maxLength(500)],
    reference: ['', Validators.maxLength(100)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<ReturnLineForm>([]),
  });

  protected readonly columns = computed<FixedColumn<ReturnLineForm>[]>(() => {
    const columns: FixedColumn<ReturnLineForm>[] = [
      { field: 'itemId', headerKey: 'lines.item', kind: 'item' },
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '110px' },
      { field: 'quantity', headerKey: 'purchasing.return.quantity', kind: 'quantity', width: '140px', total: true },
      { field: 'batchNumber', headerKey: 'purchasing.receipt.lots.batch', kind: 'custom', width: '150px' },
      { field: 'serials', headerKey: 'purchasing.receipt.lots.serials', kind: 'custom', width: '180px' },
      { field: 'costBase', headerKey: 'purchasing.return.costBase', kind: 'computed', format: 'money', width: '130px', total: true, sensitive: SENSITIVE.viewCost, value: (l) => this.line(l)?.costBase ?? null },
    ];
    if (this.status() === 'Posted') {
      columns.push(
        { field: 'unbilled', headerKey: 'purchasing.return.unbilled', kind: 'computed', format: 'quantity', width: '100px', value: (l) => this.line(l)?.unbilledBaseQuantity ?? null },
        { field: 'billed', headerKey: 'purchasing.return.billed', kind: 'computed', format: 'quantity', width: '100px', value: (l) => this.line(l)?.billedBaseQuantity ?? null },
      );
    }
    return columns;
  });

  constructor() {
    super();
    this.init(this.form);
  }

  private line(form: ReturnLineForm): ReturnLineDto | undefined {
    const id = form.controls.id.value;
    return id ? this.doc()?.lines.find((l) => l.id === id) : undefined;
  }

  protected fetch(id: string) {
    return this.api.purchaseReturn(id);
  }

  protected create(): Promise<ReturnDto> {
    return Promise.reject(new Error('A return is copied from its receipt'));
  }

  protected update(id: string, body: SaveReturnBody) {
    return this.api.updateReturn(id, body);
  }

  protected startNew(): void {
    this.form.setControl('lines', new FormArray<ReturnLineForm>([]));
  }

  protected apply(doc: ReturnDto): void {
    this.form.reset({ documentDate: doc.documentDate, reason: doc.reason ?? '', reference: doc.reference ?? '', notes: doc.notes ?? '' });
    this.form.setControl('lines', new FormArray<ReturnLineForm>(doc.lines.map((l) => returnLineForm(l))));
  }

  protected body(): SaveReturnBody {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      reason: v.reason.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      lines: v.lines
        .filter((l) => (l.quantity ?? 0) > 0)
        .map((l) => {
          const serials = splitSerials(l.serials);
          return { id: l.id, receiptLineId: l.receiptLineId, quantity: l.quantity ?? 0, batchNumber: l.batchNumber.trim() || null, serialNumbers: serials.length ? serials : null, description: l.description.trim() || null };
        }),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }
}
