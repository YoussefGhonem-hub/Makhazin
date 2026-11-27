import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiError, isApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { CountEntryRequest, CountSheetLineDto, CountView, ItemDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { displayNumber } from '../../../shared/document/lifecycle';
import { ItemPicker, LocationPicker } from '../../../shared/pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { MkChip } from '../../../shared/ui/chip';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { MkProgressBar } from '../../../shared/ui/spinner';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { MkSwitch } from '../../../shared/ui/switch';
import { InvNames } from '../shared/inv-names';
import { ScanBox, ScanFeedback } from '../shared/scan-box';
import { CountRow, countProgress, countRows, isCounted, sheetLines, withLine } from './count-lines';

/** Cards shown at once; the rest comes with "show more" (a full count can have thousands of lines). */
const STEP = 40;

/**
 * The counting screen (P10, SPEC §5.5), for a phone or a handheld: choose where you count, then scan — a piece, a carton, a scale label, a
 * batch or a serial — or type the quantity on the line's card. Every count is sent at once (several people can count the same session);
 * nothing here shows the book quantity.
 */
@Component({
  selector: 'mk-inv-count-sheet-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    QuantityPipe,
    DatePipe,
    Page,
    MkButton,
    MkIconButton,
    MkChip,
    Badge,
    MkDialog,
    MkDialogFooter,
    MkDatePicker,
    MkInput,
    MkNumberInput,
    MkRadioGroup,
    MkSelect,
    MkSwitch,
    MkProgressBar,
    ItemPicker,
    LocationPicker,
    EmptyState,
    Field,
    Icon,
    SkeletonList,
    StateSwitcher,
    StateTemplate,
    ScanBox,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="narrow">
      <a mkActions mkButton="outlined" [routerLink]="['/inventory/counts', id()]"><mk-icon name="check" />{{ 'inventory.counts.finish' | t }}</a>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton-list [count]="5" /></ng-template>
        <ng-template mkState="content">
          @if (open()) {
            <div class="sheet">
              <div class="progress">
                <span>{{ 'inventory.counts.progress' | t: { counted: progress().counted, total: progress().total } }}</span>
                <mk-progress-bar [value]="progress().percent" [max]="100" [label]="'inventory.counts.progress' | t: { counted: progress().counted, total: progress().total }" />
              </div>
              <div class="setup">
                @if (locations().length > 1) {
                  <mk-field for="sheet-location" [label]="'inventory.counts.where' | t">
                    <mk-select inputId="sheet-location" [options]="locationOptions()" [value]="locationId()" (valueChange)="setLocation($any($event))" filter />
                  </mk-field>
                }
                <mk-field for="sheet-quantity" [label]="'inventory.counts.perScan' | t" [hint]="'inventory.counts.perScanHint' | t">
                  <mk-number-input inputId="sheet-quantity" [value]="perScan()" (valueChange)="perScan.set($event)" [min]="0" [fractionDigits]="6" showButtons />
                </mk-field>
                <mk-radio-group class="wide" [value]="mode()" (valueChange)="mode.set($any($event))" appearance="segmented" [options]="modes()" [ariaLabel]="'inventory.counts.mode' | t" />
              </div>

              <mk-inv-scan-box #box inputId="sheet-scan" [label]="'inventory.scan.count' | t" [feedback]="feedback()" [busy]="sending()" autofocus (scanned)="onScan($event)" />

              @if (last(); as row) {
                <section class="last" [attr.aria-label]="'inventory.counts.last' | t">
                  <div class="what">
                    <span class="name" dir="auto">{{ row.itemName }}</span>
                    <span class="meta"><bdi dir="ltr">{{ row.itemCode }}</bdi> · <bdi dir="ltr">{{ row.locationCode }}</bdi>
                      @if (row.batchNumber) {
                        · <bdi dir="ltr">{{ row.batchNumber }}</bdi>
                      }
                    </span>
                  </div>
                  <bdi dir="ltr" class="big mk-num">{{ row.counted ?? 0 | mkQty }}</bdi>
                  @if (row.tracking !== 'Serial') {
                    <div class="steps">
                      <button type="button" mkIconButton [label]="'inventory.counts.minus' | t" [disabled]="sending() || (row.counted ?? 0) <= 0" (click)="bump(row, -1)"><mk-icon name="minus" /></button>
                      <button type="button" mkIconButton [label]="'inventory.counts.plus' | t" [disabled]="sending()" (click)="bump(row, 1)"><mk-icon name="plus" /></button>
                    </div>
                  }
                </section>
              }

              <div class="tools">
                <label class="search">
                  <mk-icon name="search" [size]="18" />
                  <span class="mk-visually-hidden">{{ 'grid.search' | t }}</span>
                  <input type="search" [placeholder]="'grid.search' | t" [value]="search()" (input)="search.set($any($event.target).value)" dir="auto" />
                </label>
                <mk-switch [value]="leftOnly()" (valueChange)="leftOnly.set($event)" [label]="'inventory.counts.leftOnly' | t" />
                <button type="button" mkButton="text" size="sm" (click)="openFound()"><mk-icon name="plus" [size]="16" />{{ 'inventory.counts.found' | t }}</button>
              </div>

              <ul class="cards" [attr.aria-label]="'inventory.counts.lines' | t">
                @for (row of shown(); track row.id) {
                  <li class="card" [class.done]="isCounted(row)" [class.current]="row.id === lastId()">
                    <div class="what">
                      <span class="name" dir="auto">{{ row.itemName }}</span>
                      <span class="meta">
                        <bdi dir="ltr">{{ row.itemCode }}</bdi>
                        @if (!locationId()) {
                          · <bdi dir="ltr">{{ row.locationCode }}</bdi>
                        }
                        @if (row.batchNumber) {
                          · <bdi dir="ltr">{{ row.batchNumber }}</bdi>
                          @if (row.expiryDate) {
                            <span>({{ row.expiryDate | mkDate }})</span>
                          }
                        }
                      </span>
                      @if (!row.inSnapshot) {
                        <mk-badge tone="info">{{ 'inventory.counts.foundBadge' | t }}</mk-badge>
                      }
                      @if (row.round > 1) {
                        <mk-badge tone="warning">{{ 'inventory.counts.roundBadge' | t: { round: row.round } }}</mk-badge>
                      }
                    </div>
                    @if (row.tracking === 'Serial') {
                      <div class="serials">
                        <span class="qty"><bdi dir="ltr" class="mk-num">{{ row.counted ?? 0 | mkQty }}</bdi></span>
                        @for (s of row.countedSerials; track s) {
                          <mk-chip><bdi dir="ltr">{{ s }}</bdi></mk-chip>
                        }
                        @if (row.countedSerials.length) {
                          <button type="button" mkButton="text" size="sm" (click)="clearSerials(row)">{{ 'inventory.counts.clear' | t }}</button>
                        }
                      </div>
                    } @else {
                      <div class="entry">
                        <mk-number-input
                          [inputId]="'count-' + row.id"
                          [value]="row.counted ?? null"
                          (valueChange)="typed(row, $event)"
                          (keydown.enter)="commit(row)"
                          (focusout)="commit(row)"
                          [min]="0"
                          [fractionDigits]="6"
                          [ariaLabel]="('inventory.counts.countedQuantity' | t) + ': ' + row.itemCode"
                        />
                        <span class="unit">{{ row.unitName }}</span>
                      </div>
                    }
                  </li>
                } @empty {
                  <li><mk-empty-state [title]="'inventory.counts.noLines' | t" [message]="'inventory.counts.noLinesHint' | t" [compact]="true" /></li>
                }
              </ul>
              @if (matching().length > shown().length) {
                <button type="button" mkButton="outlined" block (click)="limit.set(limit() + step)">{{ 'inventory.counts.more' | t: { count: matching().length - shown().length } }}</button>
              }
            </div>
          } @else {
            <mk-empty-state [title]="'inventory.counts.notOpen' | t" [message]="'inventory.counts.notOpenHint' | t" />
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    <mk-dialog [(visible)]="finding" [header]="(needBatch() ? 'inventory.counts.whichBatch' : 'inventory.counts.found') | t" width="28rem" sheet>
      <form id="mk-inv-found" class="form" [formGroup]="foundForm" (ngSubmit)="saveFound()" novalidate>
        <p class="hint">{{ (needBatch() ? 'inventory.counts.whichBatchHint' : 'inventory.counts.foundHint') | t }}</p>
        <mk-field for="found-item" [label]="'inventory.fields.item' | t" [control]="foundForm.controls.itemId" required>
          <mk-item-picker inputId="found-item" formControlName="itemId" [readonly]="needBatch()" scanButton (picked)="onFoundItem($event)" />
        </mk-field>
        @if (locations().length > 1) {
          <mk-field for="found-location" [label]="'inventory.fields.location' | t" [control]="foundForm.controls.locationId" required>
            <mk-location-picker inputId="found-location" formControlName="locationId" [warehouseId]="count()?.warehouseId ?? null" [kinds]="['Default', 'Bin', 'Damaged', 'SalesRepCustody']" />
          </mk-field>
        }
        @if (foundTracking() === 'Batch') {
          @if (knownBatches().length) {
            <div class="chips">
              @for (b of knownBatches(); track b.id) {
                <button type="button" mkButton="outlined" size="sm" (click)="foundForm.patchValue({ batchNumber: b.batchNumber ?? '', expiryDate: b.expiryDate })"><bdi dir="ltr">{{ b.batchNumber }}</bdi></button>
              }
            </div>
          }
          <mk-field for="found-batch" [label]="'inventory.tracking.batch' | t" [control]="foundForm.controls.batchNumber" required>
            <input mkInput id="found-batch" formControlName="batchNumber" dir="ltr" autocomplete="off" />
          </mk-field>
          <mk-field for="found-expiry" [label]="'inventory.tracking.expiry' | t" [control]="foundForm.controls.expiryDate">
            <mk-date-picker inputId="found-expiry" formControlName="expiryDate" />
          </mk-field>
        }
        @if (foundTracking() === 'Serial') {
          <mk-field for="found-serial" [label]="'inventory.tracking.serial' | t" [control]="foundForm.controls.serialNumber" required>
            <input mkInput id="found-serial" formControlName="serialNumber" dir="ltr" autocomplete="off" />
          </mk-field>
        } @else {
          <mk-field for="found-quantity" [label]="'inventory.fields.quantity' | t" [control]="foundForm.controls.quantity" required>
            <mk-number-input inputId="found-quantity" formControlName="quantity" [min]="0" [fractionDigits]="6" showButtons />
          </mk-field>
        }
        @if (foundError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ foundError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="finding.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-found" mkButton="filled" [loading]="sending()">{{ 'inventory.counts.record' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .sheet { display: grid; gap: 14px; }
    .progress { display: grid; gap: 6px; font: var(--mk-label-l); }
    .setup { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); align-items: start; }
    .setup .wide { grid-column: 1 / -1; }
    .last { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .last .meta { color: inherit; opacity: 0.85; }
    .big { font: var(--mk-display-s); }
    .steps { display: flex; gap: 4px; }
    .tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
    .search { display: flex; align-items: center; gap: 8px; flex: 1 1 200px; padding-inline: 12px; min-block-size: 44px; border: 1px solid var(--mk-field-border); border-radius: var(--mk-field-radius); background: var(--mk-field); }
    .search input { flex: 1; min-inline-size: 0; border: 0; background: transparent; color: inherit; font: var(--mk-body-l); outline: none; }
    .search:focus-within { outline: 2px solid var(--mk-primary); outline-offset: 1px; }
    .cards { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .card { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); border: 1px solid transparent; }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border-color: var(--mk-outline-variant); }
    .card.done { border-color: var(--mk-primary); }
    .card.current { box-shadow: 0 0 0 2px var(--mk-primary); }
    .what { display: grid; gap: 2px; flex: 1 1 180px; min-inline-size: 0; justify-items: start; }
    .name { font: var(--mk-title-s); }
    .meta { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .entry { display: flex; align-items: center; gap: 8px; inline-size: 190px; }
    .entry mk-number-input { flex: 1; }
    .unit { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .serials { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .qty { font: var(--mk-title-m); font-weight: 700; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CountSheetPage implements OnInit {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly names = inject(InvNames);
  private readonly box = viewChild<ScanBox>('box');

  readonly id = input.required<string>();
  protected readonly isCounted = isCounted;
  protected readonly step = STEP;

  protected readonly count = signal<CountView | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly locationId = signal<string | null>(null);
  protected readonly perScan = signal<number | null>(null);
  protected readonly mode = signal<'Add' | 'Set'>('Add');
  protected readonly search = signal('');
  protected readonly leftOnly = signal(false);
  protected readonly limit = signal(STEP);
  protected readonly sending = signal(false);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  protected readonly lastId = signal<string | null>(null);
  protected readonly finding = signal(false);
  protected readonly needBatch = signal(false);
  protected readonly foundError = signal<string | null>(null);
  protected readonly foundItem = signal<string | null>(null);
  private readonly drafts = new Map<string, number | null>();
  private scans = 0;

  protected readonly foundForm = inject(FormBuilder).nonNullable.group({
    itemId: [null as string | null, Validators.required],
    locationId: [null as string | null],
    batchNumber: ['', Validators.maxLength(60)],
    expiryDate: [null as string | null],
    serialNumber: ['', Validators.maxLength(60)],
    quantity: [1 as number | null, Validators.min(0)],
  });

  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.count() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const c = this.count();
    return c ? this.i18n.t('inventory.counts.sheetTitle', { number: displayNumber(c) }) : null;
  });
  protected readonly open = computed(() => this.count()?.status === 'Draft' && this.count()?.stage === 'Counting');
  protected readonly progress = computed(() => countProgress(this.count()?.lines ?? []));
  protected readonly locations = computed(() => {
    const c = this.count();
    const all = (this.names.warehouse(c?.warehouseId)?.locations ?? []).filter((l) => ['Default', 'Bin', 'Damaged', 'SalesRepCustody'].includes(l.kind) && l.isActive);
    return c?.scope === 'Location' ? all.filter((l) => c.scopeIds.includes(l.id)) : all;
  });
  protected readonly locationOptions = computed(() => [{ value: null as string | null, label: this.i18n.t('inventory.counts.anywhere') }, ...this.locations().map((l) => ({ value: l.id as string | null, label: this.i18n.name(l), hint: l.code }))]);
  protected readonly modes = computed(() => (['Add', 'Set'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.counts.modes.${value}`) })));

  private readonly rows = computed<CountRow[]>(() =>
    countRows(this.count()?.lines ?? [], {
      itemCode: (id) => this.names.itemCode(id),
      itemName: (id) => this.names.itemName(id),
      unitName: (id) => this.names.unitName(id, null),
      tracking: (id) => this.names.item(id)?.tracking ?? 'None',
      locationCode: (id) => this.names.locationCode(id),
    }),
  );
  protected readonly matching = computed(() => sheetLines(this.rows(), { locationId: this.locationId(), search: this.search(), leftOnly: this.leftOnly() }));
  protected readonly shown = computed(() => this.matching().slice(0, this.limit()));
  protected readonly last = computed(() => this.rows().find((r) => r.id === this.lastId()) ?? null);
  protected readonly foundTracking = computed(() => this.names.item(this.foundItem())?.tracking ?? 'None');
  protected readonly knownBatches = computed(() => this.rows().filter((r) => r.itemId === this.foundItem() && r.batchNumber));

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const count = await this.api.count(this.id());
      await Promise.all([this.names.loadItems(count.lines.map((l) => l.itemId)), this.names.loadWarehouses()]);
      this.count.set(count);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected setLocation(id: string | null): void {
    this.locationId.set(id);
    this.limit.set(STEP);
    this.box()?.focus();
  }

  private merge(line: CountSheetLineDto): void {
    this.count.update((c) => (c ? { ...c, lines: withLine(c.lines, line) } : c));
    this.lastId.set(line.id);
  }

  private say(tone: 'success' | 'error', text: string): void {
    this.feedback.set({ tone, text, id: ++this.scans });
  }

  protected async onScan(code: string): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      const result = await this.api.countScan(this.id(), { code, locationId: this.locationId(), quantity: this.perScan(), mode: this.mode() });
      await this.names.loadItems([result.line.itemId]);
      this.merge(result.line);
      this.say('success', this.i18n.t('inventory.counts.scanned', { item: result.itemCode, total: result.line.counted ?? 0 }));
    } catch (failure) {
      if (isApiError(failure, 'INV_BATCH_REQUIRED')) await this.askBatch(code, failure);
      else this.say('error', this.errors.describe(failure));
    } finally {
      this.sending.set(false);
    }
  }

  /** A plain barcode of a batch item: which batch was it? */
  private async askBatch(code: string, failure: ApiError): Promise<void> {
    try {
      const scan = await this.api.scan(code, null, this.count()?.warehouseId);
      await this.names.loadItems([scan.itemId]);
      this.resetFound(scan.itemId, this.perScan() ?? scan.baseQuantity ?? 1);
      this.needBatch.set(true);
      this.finding.set(true);
    } catch {
      this.say('error', this.errors.describe(failure));
    }
  }

  protected typed(row: CountRow, value: number | null): void {
    if (value === (row.counted ?? null)) this.drafts.delete(row.id);
    else this.drafts.set(row.id, value);
  }

  /** Sends a typed quantity (Enter, or leaving the field). */
  protected async commit(row: CountRow): Promise<void> {
    if (!this.drafts.has(row.id)) return;
    const value = this.drafts.get(row.id) ?? null;
    this.drafts.delete(row.id);
    if (value === null) return;
    await this.send({ lineId: row.id, quantity: value, mode: 'Set' });
  }

  protected async bump(row: CountRow, by: number): Promise<void> {
    await this.send({ lineId: row.id, quantity: Math.max((row.counted ?? 0) + by, 0), mode: 'Set' });
  }

  protected async clearSerials(row: CountRow): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.counts.clearTitle', messageKey: 'inventory.counts.clearMessage', params: { item: row.itemCode }, acceptKey: 'inventory.counts.clear', danger: true }))) return;
    await this.send({ lineId: row.id, quantity: 0, mode: 'Set' });
  }

  private async send(entry: CountEntryRequest): Promise<boolean> {
    this.sending.set(true);
    try {
      const line = await this.api.countEntry(this.id(), entry);
      this.merge(line);
      this.say('success', this.i18n.t('inventory.counts.scanned', { item: this.names.itemCode(line.itemId), total: line.counted ?? 0 }));
      return true;
    } catch (failure) {
      this.notify.error(failure);
      await this.load();
      return false;
    } finally {
      this.sending.set(false);
    }
  }

  // ---- Something the list does not have ------------------------------------------------------

  private resetFound(itemId: string | null, quantity: number): void {
    this.foundError.set(null);
    this.foundItem.set(itemId);
    const home = this.locations().find((l) => l.kind === 'Default') ?? this.locations()[0];
    this.foundForm.reset({ itemId, locationId: this.locationId() ?? home?.id ?? null, batchNumber: '', expiryDate: null, serialNumber: '', quantity });
  }

  protected openFound(): void {
    this.needBatch.set(false);
    this.resetFound(null, 1);
    this.finding.set(true);
  }

  protected onFoundItem(item: ItemDto | null): void {
    if (item) this.names.remember(item);
    this.foundItem.set(item?.id ?? null);
  }

  protected async saveFound(): Promise<void> {
    const v = this.foundForm.getRawValue();
    const tracking = this.foundTracking();
    this.foundError.set(null);
    if (!v.itemId || (tracking === 'Batch' && !v.batchNumber.trim()) || (tracking === 'Serial' && !v.serialNumber.trim())) {
      this.foundForm.markAllAsTouched();
      this.foundError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    this.sending.set(true);
    try {
      const line = await this.api.countEntry(this.id(), {
        itemId: v.itemId,
        locationId: v.locationId,
        batchNumber: tracking === 'Batch' ? v.batchNumber.trim() : null,
        expiryDate: tracking === 'Batch' ? v.expiryDate : null,
        serialNumber: tracking === 'Serial' ? v.serialNumber.trim() : null,
        quantity: tracking === 'Serial' ? 1 : (v.quantity ?? 0),
        mode: this.mode(),
      });
      await this.names.loadItems([line.itemId]);
      this.merge(line);
      this.say('success', this.i18n.t('inventory.counts.scanned', { item: this.names.itemCode(line.itemId), total: line.counted ?? 0 }));
      this.finding.set(false);
    } catch (failure) {
      if (!applyServerErrors(this.foundForm, failure)) this.foundError.set(this.errors.describe(failure));
    } finally {
      this.sending.set(false);
    }
  }
}
