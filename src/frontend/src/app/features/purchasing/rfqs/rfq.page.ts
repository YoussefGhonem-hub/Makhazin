import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { RfqDto, RfqLineDto, RfqVendorDto, RfqVendorStatus, SaveRfqBody } from '../../../core/api/api-purchasing.types';
import { DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn, LineItemEvent } from '../../../shared/lines/line-editor.types';
import { MkButton } from '../../../shared/ui/button';
import { Badge, BadgeTone } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { PU_TYPES, PURCHASING_MODULE } from '../purchasing.access';
import { vendorSearch } from '../shared/doc-search';
import { PuDocShell, PuDocumentPage, todayIso } from '../shared/pu-document';
import { RfqReplyDialog } from './rfq-reply-dialog';
import { RfqSendDialog } from './rfq-send-dialog';

export type RfqLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  neededBy: FormControl<string | null>;
  warehouseId: FormControl<string | null>;
}>;

function rfqLineForm(l: Partial<RfqLineDto> = {}): RfqLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    itemId: new FormControl<string | null>(l.itemId ?? null),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    unitId: new FormControl<string | null>(l.unitId ?? null),
    quantity: new FormControl<number | null>(l.quantity ?? null, [Validators.min(0)]),
    neededBy: new FormControl<string | null>(l.neededBy ?? null),
    warehouseId: new FormControl<string | null>(l.warehouseId ?? null),
  });
}

const blank = (line: RfqLineForm) => {
  const v = line.getRawValue();
  return !v.itemId && !v.description.trim() && !v.quantity;
};

export const VENDOR_TONES: Record<RfqVendorStatus, BadgeTone> = { Invited: 'neutral', Sent: 'info', Responded: 'success', Declined: 'danger', Awarded: 'attention' };

/**
 * A request for quotation (SPEC §6 step 2, `/purchasing/rfqs/:id`): lines asked of several
 * vendors. Once released (posted) it is sent — an email and a PDF per vendor — and each vendor's
 * reply is typed here (price per line, lead time, payment days, validity). The comparison ranks
 * the vendors and awards the winners into purchase order drafts.
 */
@Component({
  selector: 'mk-pu-rfq-page',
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
    Badge,
    Icon,
    RfqSendDialog,
    RfqReplyDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      @if (released()) {
        <ng-container puActions>
          <button *mkCan="printKey; module: module" type="button" mkButton="tonal" (click)="sending.set(true)"><mk-icon name="send" />{{ 'purchasing.rfq.sendToVendors' | t }}</button>
          <a mkButton="filled" [routerLink]="['/purchasing/rfqs', doc()!.id, 'compare']"><mk-icon name="git-compare" />{{ 'purchasing.rfq.compare' | t }}</a>
        </ng-container>
      }

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.rfq.header' | t" [description]="'purchasing.rfq.help' | t">
          <mk-field for="rfq-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="rfq-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="rfq-branch" [label]="'purchasing.fields.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="rfq-branch" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
          <mk-field for="rfq-due" [label]="'purchasing.fields.responseDueDate' | t" [control]="form.controls.responseDueDate">
            <mk-date-picker inputId="rfq-due" formControlName="responseDueDate" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="rfq-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="rfq-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="rfq-vendors" class="wide" [label]="'purchasing.rfq.vendors' | t" [hint]="'purchasing.rfq.vendorsHint' | t" [control]="form.controls.vendorIds" required>
            <mk-select inputId="rfq-vendors" formControlName="vendorIds" multiple [search]="searchVendors" [selected]="vendorLabels()" [maxChips]="6" [placeholder]="'purchasing.rfq.addVendors' | t" />
          </mk-field>
          <mk-field for="rfq-description" class="wide" [label]="'purchasing.fields.description' | t" [control]="form.controls.description">
            <input mkInput id="rfq-description" formControlName="description" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="rfq-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="rfq-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
          </mk-field>
        </mk-form-section>
      </form>

      <mk-line-editor
        puLines
        [lines]="form.controls.lines"
        [columns]="columns()"
        [newLine]="newLine"
        [isBlank]="isBlank"
        [context]="{ companyId: companyId(), branchId: form.controls.branchId.value }"
        [onItem]="fillItem"
        [serverErrors]="serverErrors()"
        [records]="doc()?.lines ?? null"
        [readonly]="!editable()"
      >
        <ng-template mkLineCell="neededBy" let-line let-index="index" let-readonly="readonly">
          @if (readonly) {
            <span>{{ line.controls.neededBy.value ? (line.controls.neededBy.value | mkDate) : '—' }}</span>
          } @else {
            <mk-date-picker [formControl]="line.controls.neededBy" [ariaLabel]="('purchasing.fields.neededBy' | t) + ' ' + (index + 1)" />
          }
        </ng-template>
      </mk-line-editor>

      @if (doc(); as d) {
          <section puBelow class="vendors mk-panel" [attr.aria-labelledby]="'rfq-vendors-title'">
            <header class="head">
              <h2 id="rfq-vendors-title">{{ 'purchasing.rfq.replies' | t }}</h2>
              <span class="count"><bdi dir="ltr">{{ replied() }}/{{ d.vendors.length }}</bdi></span>
            </header>
            @if (d.status !== 'Posted') {
              <p class="hint">{{ 'purchasing.rfq.releaseFirst' | t }}</p>
            }
            <ul class="list">
              @for (v of d.vendors; track v.id) {
                <li class="vendor">
                  <div class="who">
                    <a class="name" [routerLink]="['/purchasing/vendors', v.partnerId]">{{ names.partner(v.partnerId) }}</a>
                    <span class="meta" dir="ltr">{{ v.email ?? ('purchasing.rfq.noEmail' | t) }}</span>
                  </div>
                  <mk-badge [tone]="tones[v.status]">{{ 'purchasing.rfq.vendorStatus.' + v.status | t }}</mk-badge>
                  <span class="meta">
                    @if (v.respondedAt) {
                      {{ 'purchasing.rfq.repliedAt' | t: { date: (v.respondedAt | mkDate: 'datetime') } }}
                    } @else if (v.sentAt) {
                      {{ 'purchasing.rfq.sentAt' | t: { date: (v.sentAt | mkDate: 'datetime') } }}
                    }
                  </span>
                  @if (v.status === 'Responded' || v.status === 'Awarded') {
                    <span class="meta">{{ 'purchasing.rfq.terms' | t: { currency: v.currencyCode ?? '', days: v.paymentDays, lead: v.leadTimeDays ?? '—' } }}</span>
                  }
                  @if (canReply() && d.status === 'Posted' && v.status !== 'Awarded') {
                    <button type="button" mkButton="outlined" size="sm" (click)="reply(v)"><mk-icon name="pencil" />{{ (v.respondedAt ? 'purchasing.rfq.editReply' : 'purchasing.rfq.enterReply') | t }}</button>
                  }
                </li>
              }
            </ul>
          </section>
      }
    </mk-pu-doc-shell>
    @if (doc(); as d) {
      <mk-pu-rfq-send-dialog [(visible)]="sending" [rfq]="d" (sent)="refresh()" />
      <mk-pu-rfq-reply-dialog [(visible)]="replying" [rfq]="d" [vendor]="replyTo()" (saved)="replied$($event)" />
    }
  `,
  styles: `
    :host { display: block; }
    .vendors { display: grid; gap: 12px; padding: 16px; border-radius: var(--mk-card-radius); }
    .head { display: flex; align-items: center; gap: 8px; }
    .head h2 { margin: 0; font: var(--mk-title-m); }
    .count { color: var(--mk-on-surface-variant); font: var(--mk-label-l); }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .vendor { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 10px 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); }
    .who { display: grid; flex: 1 1 200px; min-inline-size: 0; }
    .name { color: var(--mk-on-surface); font: var(--mk-title-s); text-decoration: none; }
    .name:hover { text-decoration: underline; }
    .name:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .meta { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class RfqPage extends PuDocumentPage<RfqDto, SaveRfqBody> {
  readonly type = PU_TYPES.rfq;
  protected readonly module = PURCHASING_MODULE;
  protected readonly printKey = 'pu.rfqs.print';
  protected readonly tones = VENDOR_TONES;
  protected readonly sending = signal(false);
  protected readonly replying = signal(false);
  protected readonly replyTo = signal<RfqVendorDto | null>(null);
  protected readonly searchVendors = vendorSearch();

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    responseDueDate: [null as string | null],
    vendorIds: [[] as string[], Validators.required],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<RfqLineForm>([rfqLineForm()]),
  });

  protected readonly released = computed(() => this.status() === 'Posted' && !this.doc()?.reversalOfId);
  protected readonly companyId = computed(() => this.context.company()?.id ?? null);
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.context.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));
  protected readonly vendorLabels = computed<SelectOption<string>[]>(() => {
    this.tick();
    return this.form.controls.vendorIds.value.map((id) => ({ value: id, label: this.names.partner(id) || id }));
  });
  protected readonly replied = computed(() => (this.doc()?.vendors ?? []).filter((v) => v.respondedAt).length);
  protected readonly canReply = computed(() => this.can('edit') && this.prices());

  protected readonly columns = computed<LineColumn<RfqLineForm>[]>(() => {
    const columns: LineColumn<RfqLineForm>[] = [
      { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '200px', purpose: 'purchase', mobile: 'main' },
      { field: 'description', headerKey: 'lines.description', kind: 'text' },
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '112px' },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, total: true },
      { field: 'neededBy', headerKey: 'purchasing.fields.neededBy', kind: 'custom', width: '150px' },
      { field: 'warehouseId', headerKey: 'lines.warehouse', kind: 'warehouse', width: '160px' },
    ];
    if (this.status() === 'Posted') {
      columns.push(
        { field: 'ordered', headerKey: 'purchasing.rfq.ordered', kind: 'computed', format: 'quantity', width: '100px', value: (l) => this.line(l)?.ordered ?? null },
        { field: 'remaining', headerKey: 'purchasing.request.remaining', kind: 'computed', format: 'quantity', width: '100px', value: (l) => this.line(l)?.remaining ?? null },
      );
    }
    return columns;
  });

  protected readonly newLine = () => rfqLineForm();
  protected readonly isBlank = blank;
  protected readonly fillItem = (event: LineItemEvent<RfqLineForm>) => {
    const c = event.line.controls;
    c.unitId.setValue(event.scan?.unitId ?? event.item.purchaseUnitId ?? event.item.baseUnitId);
    if (event.scan?.quantity || !c.quantity.value) c.quantity.setValue(event.scan?.quantity ?? 1);
    if (!c.description.value) c.description.setValue(this.i18n.name(event.item));
  };

  constructor() {
    super();
    this.init(this.form);
  }

  private line(form: RfqLineForm): RfqLineDto | undefined {
    const id = form.controls.id.value;
    return id ? this.doc()?.lines.find((l) => l.id === id) : undefined;
  }

  protected fetch(id: string) {
    return this.api.rfq(id);
  }

  protected create(body: SaveRfqBody) {
    return this.api.createRfq(body);
  }

  protected update(id: string, body: SaveRfqBody) {
    return this.api.updateRfq(id, body);
  }

  protected startNew(): void {
    this.form.reset({ documentDate: todayIso(), branchId: this.context.branch()?.id ?? '', responseDueDate: null, vendorIds: [], reference: '', description: '', notes: '' });
    this.form.setControl('lines', new FormArray<RfqLineForm>([rfqLineForm()]));
  }

  protected apply(doc: RfqDto): void {
    this.form.reset({
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      responseDueDate: doc.responseDueDate,
      vendorIds: doc.vendors.map((v) => v.partnerId),
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('lines', new FormArray<RfqLineForm>(doc.lines.map((l) => rfqLineForm(l))));
  }

  protected override check(): string | null {
    return this.form.controls.lines.controls.some((l) => !blank(l)) ? null : this.i18n.t('purchasing.doc.needLines');
  }

  protected body(): SaveRfqBody {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      branchId: v.branchId,
      responseDueDate: v.responseDueDate,
      vendorIds: v.vendorIds,
      reference: v.reference.trim() || null,
      description: v.description.trim() || null,
      notes: v.notes.trim() || null,
      lines: this.form.controls.lines.controls
        .filter((l) => !blank(l))
        .map((l) => {
          const x = l.getRawValue();
          return { id: x.id, itemId: x.itemId, description: x.description.trim() || null, unitId: x.unitId, quantity: x.quantity ?? 0, neededBy: x.neededBy, warehouseId: x.warehouseId };
        }),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }

  protected reply(vendor: RfqVendorDto): void {
    this.replyTo.set(vendor);
    this.replying.set(true);
  }

  protected async replied$(rfq: RfqDto): Promise<void> {
    this.show(rfq);
    await this.shell()?.chatter()?.reload();
  }
}
