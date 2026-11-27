import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { ItemDto, LabelTemplateDto } from '../../../core/api/api-inventory.types';
import type { ListResult } from '../../../core/api/api-types';
import { ListsApi } from '../../../core/api/api-workspace';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { saveBlob } from '../../../shared/data-grid/saved-filters';
import { displayNumber } from '../../../shared/document/lifecycle';
import { ItemPicker, UnitPicker } from '../../../shared/pickers';
import { printBlob } from '../../../shared/report/report-page';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { INVENTORY_MODULE } from '../inventory.access';
import { InvNames } from '../shared/inv-names';
import { ScanBox, ScanFeedback } from '../shared/scan-box';

/** One item's labels: how many, in which unit, with a batch or serial and a price when wanted. */
export interface LabelRow {
  key: number;
  itemId: string;
  unitId: string | null;
  copies: number;
  batchNumber: string;
  serialNumber: string;
  price: number | null;
}

/** The labels of a print, at most the server's 2,000. Pure. */
export function labelCount(rows: readonly Pick<LabelRow, 'copies'>[]): number {
  return rows.reduce((sum, r) => sum + Math.max(0, Math.floor(r.copies || 0)), 0);
}

/** How many sheets a print takes (a sheet of `perPage`, its first `skip` slots used already). Pure. */
export function sheets(count: number, perPage: number, skip: number): number {
  if (count <= 0) return 0;
  return perPage <= 1 ? count : Math.ceil((count + Math.min(skip, perPage - 1)) / perPage);
}

type Source = 'items' | 'document';
type DocKind = 'inv.opening' | 'inv.transfer' | 'inv.whReceipt';
const DOC_LISTS: Record<DocKind, { list: string; filters: { field: string; op: string; value: unknown }[] }> = {
  'inv.opening': { list: 'inv.openings', filters: [{ field: 'status', op: 'eq', value: 'Posted' }] },
  'inv.transfer': { list: 'inv.transfers', filters: [{ field: 'status', op: 'eq', value: 'Posted' }] },
  'inv.whReceipt': { list: 'inv.flows', filters: [{ field: 'direction', op: 'eq', value: 'Inbound' }] },
};
const MAX_LABELS = 2000;

/**
 * Shelf labels (P10, SPEC §5.9): for chosen items (typed, picked or scanned; as many copies of each, with a batch, a serial or a price), or as
 * many as a document brought in (an opening, a transfer, a warehouse receipt). Choose a template, see the PDF, print it or save it.
 */
@Component({
  selector: 'mk-inv-labels-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, Field, MkButton, MkIconButton, MkInput, MkNumberInput, MkRadioGroup, MkSelect, ItemPicker, UnitPicker, Icon, ScanBox],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.labels.title' | t" [subtitle]="'inventory.labels.hint' | t" width="wide">
      <a *mkCan="'inv.labels.view'; module: module" mkActions mkButton="outlined" routerLink="/inventory/settings/label-templates"><mk-icon name="sliders-h" />{{ 'inventory.labels.templates' | t }}</a>
      <div class="layout">
        <section class="setup">
          <mk-radio-group [value]="source()" (valueChange)="source.set($any($event))" appearance="segmented" [options]="sources()" [ariaLabel]="'inventory.labels.source' | t" />
          @if (source() === 'items') {
            <mk-inv-scan-box inputId="labels-scan" [label]="'inventory.scan.labels' | t" [feedback]="feedback()" (scanned)="onScan($event)" />
            <div class="add">
              <mk-field class="grow" for="labels-item" [label]="'inventory.labels.addItem' | t">
                <mk-item-picker inputId="labels-item" [value]="picking()" (picked)="addItem($event)" />
              </mk-field>
            </div>
            <ul class="rows">
              @for (row of rows(); track row.key) {
                <li class="row">
                  <div class="what">
                    <span class="name" dir="auto">{{ names.itemName(row.itemId) }}</span>
                    <bdi dir="ltr" class="meta">{{ names.itemCode(row.itemId) }}</bdi>
                  </div>
                  <mk-field [for]="'lb-unit-' + row.key" [label]="'lines.unit' | t">
                    <mk-unit-picker [inputId]="'lb-unit-' + row.key" [itemId]="row.itemId" [value]="row.unitId" (valueChange)="change(row, { unitId: $event })" />
                  </mk-field>
                  <mk-field [for]="'lb-copies-' + row.key" [label]="'inventory.labels.copies' | t">
                    <mk-number-input [inputId]="'lb-copies-' + row.key" [value]="row.copies" (valueChange)="change(row, { copies: $event ?? 0 })" [min]="1" [max]="max" showButtons />
                  </mk-field>
                  @if (names.item(row.itemId)?.tracking === 'Batch') {
                    <mk-field [for]="'lb-batch-' + row.key" [label]="'inventory.fields.batch' | t">
                      <input mkInput [id]="'lb-batch-' + row.key" [value]="row.batchNumber" (input)="change(row, { batchNumber: $any($event.target).value })" dir="ltr" />
                    </mk-field>
                  }
                  @if (names.item(row.itemId)?.tracking === 'Serial') {
                    <mk-field [for]="'lb-serial-' + row.key" [label]="'inventory.fields.serial' | t">
                      <input mkInput [id]="'lb-serial-' + row.key" [value]="row.serialNumber" (input)="change(row, { serialNumber: $any($event.target).value })" dir="ltr" />
                    </mk-field>
                  }
                  @if (showsPrice()) {
                    <mk-field [for]="'lb-price-' + row.key" [label]="'inventory.labels.price' | t" [hint]="'inventory.labels.priceHint' | t">
                      <mk-number-input [inputId]="'lb-price-' + row.key" [value]="row.price" (valueChange)="change(row, { price: $event })" [min]="0" [fractionDigits]="2" />
                    </mk-field>
                  }
                  <button type="button" mkIconButton [label]="'inventory.labels.removeItem' | t" (click)="remove(row)"><mk-icon name="trash" /></button>
                </li>
              } @empty {
                <li class="empty">{{ 'inventory.labels.noItems' | t }}</li>
              }
            </ul>
          } @else {
            <div class="doc">
              <mk-field for="labels-doc-kind" [label]="'inventory.labels.documentType' | t">
                <mk-select inputId="labels-doc-kind" [options]="docKinds()" [value]="docKind()" (valueChange)="setDocKind($any($event))" />
              </mk-field>
              <mk-field class="grow" for="labels-doc" [label]="'inventory.labels.document' | t" [hint]="'inventory.labels.bySourceHint' | t">
                <mk-select inputId="labels-doc" [options]="docOptions()" [value]="docId()" (valueChange)="docId.set($any($event))" [search]="searchDocs" filter [placeholder]="'inventory.labels.searchDocument' | t" />
              </mk-field>
            </div>
          }

          <div class="print">
            <mk-field for="labels-template" [label]="'inventory.labels.template' | t">
              <mk-select inputId="labels-template" [options]="templateOptions()" [value]="templateId()" (valueChange)="templateId.set($any($event))" />
            </mk-field>
            @if (perPage() > 1) {
              <mk-field for="labels-skip" [label]="'inventory.labels.skip' | t" [hint]="'inventory.labels.skipHint' | t">
                <mk-number-input inputId="labels-skip" [value]="skip()" (valueChange)="skip.set($event ?? 0)" [min]="0" [max]="perPage() - 1" showButtons />
              </mk-field>
            }
            <mk-field for="labels-language" [label]="'inventory.labels.language' | t">
              <mk-select inputId="labels-language" [options]="languages()" [value]="language()" (valueChange)="language.set($any($event))" />
            </mk-field>
            @if (branchOptions().length > 1) {
              <mk-field for="labels-branch" [label]="'inventory.fields.branch' | t" [hint]="'inventory.labels.branchHint' | t">
                <mk-select inputId="labels-branch" [options]="branchOptions()" [value]="branchId()" (valueChange)="branchId.set($any($event))" />
              </mk-field>
            }
          </div>
          @if (source() === 'items') {
            <p class="count" role="status">{{ 'inventory.labels.summary' | t: { count: count(), sheets: sheetCount() } }}</p>
          }
          @if (problem()) {
            <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ problem() }}</p>
          }
          <div class="actions">
            <button type="button" mkButton="outlined" [loading]="busy() === 'preview'" [disabled]="!ready()" (click)="render('preview')"><mk-icon name="eye" />{{ 'inventory.labels.preview' | t }}</button>
            <button type="button" mkButton="outlined" [loading]="busy() === 'save'" [disabled]="!ready()" (click)="render('save')"><mk-icon name="download" />{{ 'inventory.labels.download' | t }}</button>
            <button *mkCan="'inv.labels.print'; module: module" type="button" mkButton="filled" [loading]="busy() === 'print'" [disabled]="!ready()" (click)="render('print')"><mk-icon name="print" />{{ 'inventory.labels.print' | t }}</button>
          </div>
        </section>
        <section class="preview" [attr.aria-label]="'inventory.labels.preview' | t">
          @if (previewUrl(); as url) {
            <iframe [src]="url" [title]="'inventory.labels.preview' | t"></iframe>
          } @else {
            <div class="placeholder"><mk-icon name="tags" [size]="40" /><p>{{ 'inventory.labels.previewHint' | t }}</p></div>
          }
        </section>
      </div>
    </mk-page>
  `,
  styles: `
    .layout { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr) minmax(280px, 420px); align-items: start; }
    @media (max-width: 1023px) { .layout { grid-template-columns: minmax(0, 1fr); } }
    .setup { display: grid; gap: 14px; min-inline-size: 0; }
    .add, .doc, .print { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
    .add .grow, .doc .grow { flex: 1 1 260px; }
    .print > * { flex: 1 1 180px; }
    .rows { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .row { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; padding: 10px 14px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .row { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .row mk-field { flex: 0 1 140px; }
    .what { display: grid; gap: 2px; flex: 1 1 200px; min-inline-size: 0; align-self: center; }
    .name { font: var(--mk-title-s); }
    .meta { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .empty, .count { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
    .preview { position: sticky; inset-block-start: 16px; min-block-size: 360px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container); overflow: hidden; }
    iframe { display: block; inline-size: 100%; block-size: 520px; border: 0; background: var(--mk-surface-container-lowest); }
    .placeholder { display: grid; place-items: center; align-content: center; gap: 8px; min-block-size: 360px; color: var(--mk-on-surface-variant); text-align: center; padding: 16px; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class LabelsPage implements OnInit {
  private readonly api = inject(InventoryApi);
  private readonly lists = inject(ListsApi);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly context = inject(BranchContext);
  protected readonly names = inject(InvNames);

  /** Query parameters: items to start with (comma-separated ids), a batch, or a document (`sourceType` + `sourceId`). */
  readonly items = input<string | null>(null);
  readonly batch = input<string | null>(null);
  readonly sourceType = input<string | null>(null);
  readonly sourceId = input<string | null>(null);

  protected readonly module = INVENTORY_MODULE;
  protected readonly max = MAX_LABELS;
  protected readonly source = signal<Source>('items');
  protected readonly rows = signal<LabelRow[]>([]);
  protected readonly picking = signal<string | null>(null);
  protected readonly templates = signal<LabelTemplateDto[]>([]);
  protected readonly templateId = signal<string | null>(null);
  protected readonly skip = signal(0);
  protected readonly language = signal<string>(this.i18n.locale());
  protected readonly branchId = signal<string | null>(null);
  protected readonly docKind = signal<DocKind>('inv.opening');
  protected readonly docId = signal<string | null>(null);
  protected readonly docOptions = signal<SelectOption<string>[]>([]);
  protected readonly busy = signal<'preview' | 'save' | 'print' | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  protected readonly previewUrl = signal<SafeResourceUrl | null>(null);
  private rawUrl: string | null = null;
  private next = 1;
  private scans = 0;

  protected readonly sources = computed(() => (['items', 'document'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.labels.sources.${value}`) })));
  protected readonly docKinds = computed(() => (Object.keys(DOC_LISTS) as DocKind[]).map((value) => ({ value, label: this.i18n.t(`inventory.labels.kinds.${value}`) })));
  protected readonly languages = computed(() => [
    { value: 'ar', label: this.i18n.t('inventory.labels.languages.ar') },
    { value: 'en', label: this.i18n.t('inventory.labels.languages.en') },
  ]);
  protected readonly templateOptions = computed(() => this.templates().filter((t) => t.isActive).map((t) => ({ value: t.id, label: this.i18n.name(t), hint: t.code })));
  protected readonly template = computed(() => this.templates().find((t) => t.id === this.templateId()) ?? null);
  protected readonly perPage = computed(() => this.template()?.perPage ?? 1);
  protected readonly showsPrice = computed(() => this.template()?.showPrice ?? false);
  protected readonly branchOptions = computed(() => this.context.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));
  protected readonly count = computed(() => labelCount(this.rows()));
  protected readonly sheetCount = computed(() => sheets(this.count(), this.perPage(), this.skip()));
  protected readonly ready = computed(() => !!this.templateId() && (this.source() === 'items' ? this.count() > 0 && this.count() <= MAX_LABELS : !!this.docId()));

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
  }

  ngOnInit(): void {
    this.branchId.set(this.context.branch()?.id ?? null);
    void this.loadTemplates();
    const ids = (this.items() ?? '').split(',').filter(Boolean);
    if (ids.length) void this.names.loadItems(ids).then(() => ids.forEach((id) => this.addRow(id)));
    const type = this.sourceType();
    if (type && this.sourceId() && type in DOC_LISTS) {
      this.source.set('document');
      this.docKind.set(type as DocKind);
      this.docId.set(this.sourceId());
      void this.searchDocs('').then((options) => this.docOptions.set(options));
    }
  }

  private async loadTemplates(): Promise<void> {
    try {
      const list = await this.api.labelTemplates();
      this.templates.set(list);
      this.templateId.set((list.find((t) => t.isDefault && t.isActive) ?? list.find((t) => t.isActive))?.id ?? null);
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    }
  }

  // ---- Items ---------------------------------------------------------------------------------

  private addRow(itemId: string, unitId: string | null = null, batchNumber = this.batch() ?? '', serialNumber = ''): void {
    const existing = this.rows().find((r) => r.itemId === itemId && r.unitId === unitId && r.batchNumber === batchNumber && !serialNumber && !r.serialNumber);
    if (existing) this.change(existing, { copies: existing.copies + 1 });
    else this.rows.update((list) => [...list, { key: this.next++, itemId, unitId, copies: 1, batchNumber, serialNumber, price: null }]);
  }

  protected addItem(item: ItemDto | null): void {
    if (!item) return;
    this.names.remember(item);
    this.addRow(item.id);
    this.picking.set(item.id);
    setTimeout(() => this.picking.set(null));
  }

  protected async onScan(code: string): Promise<void> {
    try {
      const scan = await this.api.scan(code);
      await this.names.loadItems([scan.itemId]);
      this.addRow(scan.itemId, scan.unitId, scan.batchNumber ?? '', scan.serialNumber ?? '');
      this.feedback.set({ tone: 'success', id: ++this.scans, text: this.i18n.t('inventory.labels.added', { item: scan.itemCode }) });
    } catch (failure) {
      this.feedback.set({ tone: 'error', id: ++this.scans, text: this.errors.describe(failure) });
    }
  }

  protected change(row: LabelRow, values: Partial<LabelRow>): void {
    this.rows.update((list) => list.map((r) => (r.key === row.key ? { ...r, ...values } : r)));
  }

  protected remove(row: LabelRow): void {
    this.rows.update((list) => list.filter((r) => r.key !== row.key));
  }

  // ---- A document ----------------------------------------------------------------------------

  protected setDocKind(kind: DocKind): void {
    this.docKind.set(kind);
    this.docId.set(null);
    this.docOptions.set([]);
  }

  protected readonly searchDocs = async (query: string): Promise<SelectOption<string>[]> => {
    const spec = DOC_LISTS[this.docKind()];
    const result = (await this.lists.query(spec.list, {
      page: 1,
      pageSize: 20,
      includeCustomFields: false,
      search: query.trim() || undefined,
      filters: spec.filters,
      sort: [{ field: this.docKind() === 'inv.whReceipt' ? 'createdAt' : 'documentDate', desc: true }],
    })) as ListResult;
    const options = result.items.map((row) => {
      const r = row as unknown as { id: string; number: string | null; draftReference?: string; documentDate?: string; sourceNumber?: string | null };
      return { value: r.id, label: r.draftReference !== undefined ? displayNumber({ number: r.number, draftReference: r.draftReference }) : (r.number ?? ''), hint: r.documentDate ?? r.sourceNumber ?? undefined };
    });
    this.docOptions.set(options);
    return options;
  };

  // ---- Printing ------------------------------------------------------------------------------

  private release(): void {
    if (this.rawUrl) URL.revokeObjectURL(this.rawUrl);
    this.rawUrl = null;
  }

  protected async render(what: 'preview' | 'save' | 'print'): Promise<void> {
    if (!this.ready()) return;
    this.busy.set(what);
    this.problem.set(null);
    try {
      const common = { templateId: this.templateId(), branchId: this.branchId(), skip: this.perPage() > 1 ? this.skip() : 0, language: this.language() };
      const file =
        this.source() === 'items'
          ? await this.api.printLabels({
              ...common,
              lines: this.rows().map((r) => ({ itemId: r.itemId, unitId: r.unitId, copies: Math.floor(r.copies), batchNumber: r.batchNumber.trim() || null, serialNumber: r.serialNumber.trim() || null, price: this.showsPrice() ? r.price : null })),
            })
          : await this.api.printLabelsOf({ ...common, sourceType: this.docKind(), sourceId: this.docId()! });
      if (what === 'print') printBlob(file.blob);
      else if (what === 'save') saveBlob(file.blob, file.fileName ?? 'labels.pdf');
      else {
        this.release();
        this.rawUrl = URL.createObjectURL(file.blob);
        this.previewUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.rawUrl));
      }
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    } finally {
      this.busy.set(null);
    }
  }
}
