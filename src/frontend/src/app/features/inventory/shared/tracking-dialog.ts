import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { BatchInfo, SerialInfo, StockBalanceInfo } from '../../../core/api/api-inventory.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { todayIso } from '../../../shared/ui/calendar';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkChip } from '../../../shared/ui/chip';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { Skeleton } from '../../../shared/ui/skeleton';
import { INVENTORY_SENSITIVE } from '../inventory.access';
import { NO_TRACKING, TrackedItem, TrackingValue, duplicates, expiryState, normalizeNumber, parseSerials, round6, trackingProblem } from './tracking';

/** A batch that can be issued: what is on hand of it here, and whether FEFO takes it first. */
export interface BatchChoice {
  number: string;
  expiryDate: string | null;
  quantity: number;
  suggested: boolean;
}

/** The batches in stock here (of one location when given), nearest expiry first, with the FEFO picks marked. Pure. */
export function batchChoices(balances: readonly StockBalanceInfo[], locationId: string | null, suggested: readonly string[]): BatchChoice[] {
  const map = new Map<string, BatchChoice>();
  for (const b of balances) {
    if (!b.batchNumber || (locationId && b.locationId !== locationId)) continue;
    if (!locationId && b.locationKind !== 'Default' && b.locationKind !== 'Bin') continue;
    const choice = map.get(b.batchNumber) ?? { number: b.batchNumber, expiryDate: b.expiryDate, quantity: 0, suggested: suggested.includes(b.batchNumber) };
    choice.quantity = round6(choice.quantity + b.quantity);
    map.set(b.batchNumber, choice);
  }
  return [...map.values()].filter((c) => c.quantity > 0).sort((a, b) => (a.expiryDate ?? '9999').localeCompare(b.expiryDate ?? '9999') || a.number.localeCompare(b.number));
}

/**
 * The batch, dates or serials of a line. Coming in: the batch's number and dates (a known batch fills its own), or the serials typed, pasted
 * or scanned one after the other. Going out: the batches in stock here with what FEFO would take first, or the serials in stock. A QR label
 * (GS1) scanned in the field fills batch, expiry or serial at once.
 *
 * ```html
 * <mk-inv-tracking-dialog [(visible)]="open" [item]="item" direction="out" [warehouseId]="w" [baseQuantity]="5" [value]="value" (saved)="apply($event)" />
 * ```
 */
@Component({
  selector: 'mk-inv-tracking-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, NumberPipe, QuantityPipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkDatePicker, MkChip, Field, Badge, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="title()" width="34rem">
      @if (item(); as it) {
        <form id="mk-inv-tracking" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
          <p class="need">
            <span>{{ 'inventory.tracking.quantity' | t }}</span>
            <bdi dir="ltr" class="mk-num">{{ baseQuantity() | mkQty }}</bdi>
            <span>{{ baseUnit() }}</span>
          </p>
          @if (it.tracking === 'Batch') {
            @if (direction() === 'out') {
              @if (loading()) {
                <mk-skeleton height="96px" radius="14px" />
              } @else if (choices().length) {
                <ul class="choices" role="radiogroup" [attr.aria-label]="'inventory.tracking.batchesHere' | t">
                  @for (choice of choices(); track choice.number) {
                    <li>
                      <button
                        type="button"
                        class="choice"
                        role="radio"
                        [attr.aria-checked]="picked() === choice.number"
                        [class.on]="picked() === choice.number"
                        [disabled]="readonly() || (stateOf(choice) === 'expired' && !allowExpired())"
                        (click)="pick(choice)"
                      >
                        <bdi dir="ltr" class="number">{{ choice.number }}</bdi>
                        <span class="expiry">
                          @if (choice.expiryDate) {
                            {{ choice.expiryDate | mkDate }}
                          }
                        </span>
                        @if (stateOf(choice) === 'expired') {
                          <mk-badge tone="danger">{{ 'inventory.tracking.expired' | t }}</mk-badge>
                        } @else if (choice.suggested) {
                          <mk-badge tone="success">{{ 'inventory.tracking.suggested' | t }}</mk-badge>
                        } @else if (stateOf(choice) === 'soon') {
                          <mk-badge tone="warning">{{ 'inventory.tracking.soon' | t }}</mk-badge>
                        }
                        <bdi dir="ltr" class="qty mk-num">{{ choice.quantity | mkQty }}</bdi>
                      </button>
                    </li>
                  }
                </ul>
                @if (breaksRule()) {
                  <p class="hint" role="status"><mk-icon name="info-circle" [size]="16" />{{ (mayOverride() ? 'inventory.tracking.overrideHint' : 'inventory.tracking.overrideNeeded') | t }}</p>
                }
              } @else if (canSeeStock()) {
                <p class="hint"><mk-icon name="info-circle" [size]="16" />{{ 'inventory.tracking.noBatches' | t }}</p>
              }
            }
            <mk-field for="trk-batch" [label]="'inventory.tracking.batch' | t" [hint]="(batchOptional() ? 'inventory.tracking.batchOptional' : 'inventory.tracking.batchHint') | t" [control]="form.controls.batchNumber" [required]="!batchOptional()">
              <input mkInput id="trk-batch" formControlName="batchNumber" dir="ltr" autocomplete="off" spellcheck="false" [readonly]="readonly()" (keydown.enter)="onBatchEnter($event)" (blur)="fillKnown()" />
            </mk-field>
            @if (direction() === 'in') {
              <div class="two">
                <mk-field for="trk-production" [label]="'inventory.tracking.production' | t" [control]="form.controls.productionDate">
                  <mk-date-picker inputId="trk-production" formControlName="productionDate" [readonly]="readonly()" />
                </mk-field>
                <mk-field for="trk-expiry" [label]="'inventory.tracking.expiry' | t" [control]="form.controls.expiryDate" [required]="it.hasExpiry">
                  <mk-date-picker inputId="trk-expiry" formControlName="expiryDate" [readonly]="readonly()" />
                </mk-field>
              </div>
              @if (known().length) {
                <p class="known-label">{{ 'inventory.tracking.knownBatches' | t }}</p>
                <div class="chips">
                  @for (b of known().slice(0, 12); track b.id) {
                    <button type="button" mkButton="outlined" size="sm" [disabled]="readonly()" (click)="useKnown(b)"><bdi dir="ltr">{{ b.number }}</bdi></button>
                  }
                </div>
              }
            }
          } @else if (it.tracking === 'Serial') {
            @if (!readonly()) {
              <mk-field for="trk-serial" [label]="'inventory.tracking.serials' | t" [hint]="(serialsOptional() ? 'inventory.tracking.serialsOptional' : 'inventory.tracking.serialsHint') | t" [control]="form.controls.serialText">
                <textarea mkInput autosize id="trk-serial" formControlName="serialText" rows="1" dir="ltr" spellcheck="false" (keydown.enter)="onSerialEnter($event)" (paste)="onPaste($event)"></textarea>
              </mk-field>
            }
            <p class="need" role="status" [class.bad]="serials().length !== baseQuantity() && serials().length > 0">
              <span>{{ 'inventory.tracking.serialCount' | t }}</span>
              <bdi dir="ltr" class="mk-num">{{ serials().length | mkNumber }} / {{ baseQuantity() | mkQty }}</bdi>
            </p>
            <div class="chips">
              @for (serial of serials(); track serial) {
                <mk-chip [removable]="!readonly()" [removeLabel]="'inventory.tracking.removeSerial' | t: { serial }" (removed)="removeSerial(serial)"><bdi dir="ltr">{{ serial }}</bdi></mk-chip>
              }
            </div>
            @if (direction() === 'out' && !readonly()) {
              @if (loading()) {
                <mk-skeleton height="72px" radius="14px" />
              } @else if (inStock().length) {
                <p class="known-label">{{ 'inventory.tracking.serialsHere' | t }}</p>
                <div class="chips scroll">
                  @for (s of inStock(); track s.id) {
                    <button type="button" mkButton="outlined" size="sm" (click)="addSerials([s.number])"><bdi dir="ltr">{{ s.number }}</bdi></button>
                  }
                </div>
              }
            }
          }
          @if (problem(); as text) {
            <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ text }}</p>
          }
        </form>
      }
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ (readonly() ? 'common.close' : 'common.cancel') | t }}</button>
        @if (!readonly()) {
          <button type="submit" form="mk-inv-tracking" mkButton="filled">{{ 'common.confirm' | t }}</button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .need { display: flex; align-items: baseline; gap: 6px; margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .need bdi { color: var(--mk-on-surface); font-weight: 600; }
    .need.bad bdi { color: var(--mk-error); }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); }
    .choices { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; max-block-size: 260px; overflow-y: auto; }
    .choice { display: flex; align-items: center; gap: 10px; inline-size: 100%; min-block-size: var(--mk-touch-target); padding: 8px 14px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); background: transparent; color: var(--mk-on-surface); font: var(--mk-body-m); text-align: start; cursor: pointer; }
    .choice:hover:not([disabled]) { background: var(--mk-state-hover); }
    .choice:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .choice.on { border-color: var(--mk-primary); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .choice[disabled] { opacity: 0.55; cursor: not-allowed; }
    .number { font-weight: 600; }
    .expiry { flex: 1; color: inherit; opacity: 0.85; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chips.scroll { max-block-size: 160px; overflow-y: auto; }
    .known-label { margin: 0; font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .hint { display: flex; align-items: center; gap: 6px; margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class TrackingDialog {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly session = inject(SessionService);

  readonly visible = model(false);
  readonly item = input<TrackedItem | null>(null);
  readonly direction = input<'in' | 'out'>('in');
  readonly warehouseId = input<string | null>(null);
  readonly locationId = input<string | null>(null);
  readonly baseQuantity = input(0);
  readonly date = input<string | null>(null);
  readonly value = input<TrackingValue>(NO_TRACKING);
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Scrap and returns to the vendor may take an expired batch. */
  readonly allowExpired = input(false, { transform: booleanAttribute });
  /** The server picks the batch by the issue rule (transfers, flows). */
  readonly batchOptional = input(false, { transform: booleanAttribute });
  /** The server takes the oldest serials (transfers, flows). */
  readonly serialsOptional = input(false, { transform: booleanAttribute });
  readonly saved = output<TrackingValue>();

  protected readonly form = inject(FormBuilder).group({
    batchNumber: ['', [Validators.maxLength(60)]],
    productionDate: [null as string | null],
    expiryDate: [null as string | null],
    serialText: [''],
  });
  protected readonly loading = signal(false);
  protected readonly choices = signal<BatchChoice[]>([]);
  protected readonly known = signal<BatchInfo[]>([]);
  protected readonly stockSerials = signal<SerialInfo[]>([]);
  protected readonly serials = signal<string[]>([]);
  protected readonly problem = signal<string | null>(null);
  protected readonly picked = signal<string | null>(null);

  protected readonly canSeeStock = computed(() => this.session.can('inv.stock.view', 'inventory'));
  protected readonly mayOverride = computed(() => this.session.can(INVENTORY_SENSITIVE.overrideIssueRule));
  protected readonly inStock = computed(() => this.stockSerials().filter((s) => !this.serials().includes(s.number) && (!this.locationId() || s.locationId === this.locationId())).slice(0, 100));
  protected readonly title = computed(() => {
    const item = this.item();
    return item ? `${item.code} · ${this.i18n.name(item)}` : '';
  });
  protected readonly baseUnit = computed(() => {
    const unit = this.item()?.units.find((u) => u.isBase);
    return unit ? this.i18n.name(unit) : '';
  });
  /** The chosen batch is not one FEFO takes first. */
  protected readonly breaksRule = computed(() => {
    const chosen = this.choices().find((c) => c.number === this.picked());
    return !!chosen && !chosen.suggested && this.choices().some((c) => c.suggested) && !this.allowExpired();
  });

  constructor() {
    this.form.controls.batchNumber.valueChanges.subscribe((v) => this.picked.set(normalizeNumber(v)));
    effect(() => {
      if (this.visible()) untracked(() => this.open());
    });
  }

  private open(): void {
    const value = this.value();
    this.problem.set(null);
    this.form.reset({ batchNumber: value.batchNumber ?? '', productionDate: value.productionDate, expiryDate: value.expiryDate, serialText: '' });
    this.serials.set([...value.serialNumbers]);
    this.choices.set([]);
    this.known.set([]);
    this.stockSerials.set([]);
    void this.loadStock();
  }

  private async loadStock(): Promise<void> {
    const item = this.item();
    if (!item || item.tracking === 'None' || !this.canSeeStock() || this.readonly()) return;
    this.loading.set(true);
    try {
      const warehouse = this.warehouseId();
      if (this.direction() === 'in') {
        if (item.tracking === 'Batch') this.known.set(await this.api.itemBatches(item.id));
      } else if (item.tracking === 'Serial') {
        this.stockSerials.set(await this.api.itemSerials(item.id, warehouse));
      } else if (warehouse) {
        const [balances, fefo] = await Promise.all([
          this.api.itemStock(item.id, warehouse),
          this.api.fefo(item.id, warehouse, Math.max(this.baseQuantity(), 1), this.date() ?? todayIso()).catch(() => null),
        ]);
        this.choices.set(batchChoices(balances, this.locationId(), fefo?.allocations.map((a) => a.number) ?? []));
      }
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected stateOf(choice: BatchChoice) {
    return expiryState(choice.expiryDate, this.date() ?? todayIso());
  }

  protected pick(choice: BatchChoice): void {
    this.form.controls.batchNumber.setValue(choice.number);
    this.form.controls.expiryDate.setValue(choice.expiryDate);
  }

  protected useKnown(batch: BatchInfo): void {
    this.form.patchValue({ batchNumber: batch.number, productionDate: batch.productionDate, expiryDate: batch.expiryDate });
  }

  /** A known batch brings its dates. */
  protected fillKnown(): void {
    const number = normalizeNumber(this.form.controls.batchNumber.value);
    const batch = this.known().find((b) => b.number === number);
    if (batch && !this.form.controls.expiryDate.value) this.useKnown(batch);
  }

  protected async onBatchEnter(event: Event): Promise<void> {
    const text = this.form.controls.batchNumber.value ?? '';
    if (!isPayload(text)) return;
    event.preventDefault();
    const scan = await this.resolve(text);
    if (scan) this.form.patchValue({ batchNumber: scan.batchNumber ?? '', expiryDate: scan.expiryDate ?? this.form.controls.expiryDate.value, productionDate: scan.productionDate ?? this.form.controls.productionDate.value });
  }

  protected async onSerialEnter(event: Event): Promise<void> {
    event.preventDefault();
    const control = this.form.controls.serialText;
    const text = control.value ?? '';
    if (!text.trim()) {
      this.save();
      return;
    }
    if (isPayload(text)) {
      const scan = await this.resolve(text);
      if (scan?.serialNumber) this.addSerials([scan.serialNumber]);
    } else {
      this.addSerials(parseSerials(text));
    }
    control.setValue('');
  }

  protected onPaste(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text') ?? '';
    if (!/[\n,;\t]/.test(text)) return;
    event.preventDefault();
    this.addSerials(parseSerials(text));
  }

  private async resolve(code: string) {
    this.problem.set(null);
    try {
      const scan = await this.api.scan(code, this.item()?.id, this.warehouseId());
      if (scan.itemId !== this.item()?.id) {
        this.problem.set(this.i18n.t('inventory.tracking.otherItem', { item: scan.itemCode }));
        return null;
      }
      return scan;
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
      return null;
    }
  }

  protected addSerials(values: readonly string[]): void {
    this.problem.set(null);
    const all = [...this.serials(), ...values];
    const again = duplicates(all);
    if (again.length) this.problem.set(this.i18n.t('inventory.tracking.duplicateSerial', { serial: again[0] }));
    this.serials.set([...new Set(all)]);
  }

  protected removeSerial(serial: string): void {
    this.serials.update((list) => list.filter((s) => s !== serial));
  }

  protected save(): void {
    const item = this.item();
    if (!item) return;
    const v = this.form.getRawValue();
    const pending = item.tracking === 'Serial' && v.serialText && !isPayload(v.serialText) ? parseSerials(v.serialText) : [];
    const value: TrackingValue = {
      batchNumber: item.tracking === 'Batch' ? normalizeNumber(v.batchNumber) : null,
      productionDate: item.tracking === 'Batch' ? (v.productionDate ?? null) : null,
      expiryDate: item.tracking === 'Batch' ? (v.expiryDate ?? null) : null,
      serialNumbers: item.tracking === 'Serial' ? [...new Set([...this.serials(), ...pending])] : [],
    };
    const problem = trackingProblem(item, value, this.baseQuantity(), {
      direction: this.direction(),
      batchOptional: this.batchOptional(),
      serialsOptional: this.serialsOptional(),
      knownBatches: this.known().map((b) => b.number),
    });
    if (problem) {
      this.problem.set(this.i18n.t(`inventory.tracking.problems.${problem}`));
      return;
    }
    this.saved.emit(value);
    this.visible.set(false);
  }
}

/** The GS1 group separator (FNC1) a scanner sends between variable-length elements. */
const GROUP_SEPARATOR = String.fromCharCode(29);

/** A GS1 element string (a QR label), not a plain number. */
export function isPayload(text: string): boolean {
  return text.includes(GROUP_SEPARATOR) || /\(\d{2,4}\)|^\][A-Za-z]\d/.test(text);
}
