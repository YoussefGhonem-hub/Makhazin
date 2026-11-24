import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, forwardRef, inject, input, model, output, signal, untracked, viewChild } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import type { ItemDto, ItemLookupDto, ItemUnitDto } from '../../core/api/api-inventory.types';
import { I18n } from '../../core/i18n/i18n.service';
import { QuantityPipe, TranslatePipe } from '../../core/i18n/pipes';
import { Lookups } from '../lookups/lookups';
import { MkAutocomplete } from '../ui/autocomplete';
import { MkIconButton } from '../ui/button';
import { ValueControl } from '../ui/control';
import { Icon } from '../ui/icon/icon';
import { uniqueId } from '../ui/ids';
import { MkOptionTemplate, SelectOption } from '../ui/options';
import { MkSelect } from '../ui/select';
import { PICKER_STYLES } from './lookup-picker';

/** What a successful scan or typed code found: the item, the unit of the barcode and, for a scale label, the quantity. */
export interface ItemScan {
  item: ItemDto;
  /** The unit the code belongs to (a carton barcode → the carton). */
  unitId: string;
  /** The quantity a scale label carries (weighed items), in that unit; else null. */
  quantity: number | null;
  code: string;
}

/**
 * An item (P9), searched on the server by code, name or barcode as the user types
 * (`GET /api/inventory/items?search=`). A code typed in full, or scanned by a hardware scanner (it
 * types the code and presses Enter), is looked up exactly (`GET /api/inventory/items/lookup`):
 * barcodes of the item or of one of its units, scale labels with an embedded weight, item codes.
 *
 * - `(picked)` gives the item (to fill unit, price and tax); `(scanned)`, just before it, gives the
 *   unit and quantity of the code; `(notFound)` the code nothing matched (the field says so too).
 * - `purpose` disables items blocked for sale or purchase.
 * - `scan(code)` feeds a code from elsewhere (a camera, a page-level scanner listener);
 *   `focusForScan()` puts the cursor in the field, text selected, for the next scan.
 *
 * ```html
 * <mk-item-picker inputId="item" formControlName="itemId" purpose="sale" (picked)="fill($event)" (scanned)="fillScan($event)" />
 * ```
 */
@Component({
  selector: 'mk-item-picker',
  imports: [MkAutocomplete, MkOptionTemplate, MkIconButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ItemPicker), multi: true }],
  template: `
    @if (readonly()) {
      <span class="mk-picker-text" [id]="inputId()">
        @if (current(); as item) {
          <bdi dir="ltr" class="code">{{ item.code }}</bdi>
          <span class="name">{{ nameOf(item) }}</span>
        } @else {
          <span class="none">—</span>
        }
      </span>
    } @else {
      <div class="row">
        <mk-autocomplete
          #box
          class="box"
          scanner
          [inputId]="inputId()"
          [value]="value()"
          (valueChange)="onValue($any($event))"
          [search]="searchFn"
          [selected]="selectedOption()"
          [placeholder]="placeholder() ?? ('pickers.item.placeholder' | t)"
          [ariaLabel]="ariaLabel()"
          [disabled]="isDisabled()"
          (optionSelected)="onOption($event)"
          (textEnter)="scan($event)"
          (focusout)="touch()"
        >
          <ng-template mkOption let-option>
            <span class="mk-picker-option">
              <bdi dir="ltr" class="code">{{ option.hint }}</bdi>
              <span class="name">{{ option.label }}</span>
              @if (option.disabled) {
                <span class="detail">{{ 'pickers.item.blocked' | t }}</span>
              }
            </span>
          </ng-template>
        </mk-autocomplete>
        @if (scanButton()) {
          <button type="button" mkIconButton [label]="'pickers.item.scan' | t" (click)="focusForScan()"><mk-icon name="scan-barcode" /></button>
        }
      </div>
      @if (missing(); as code) {
        <span class="missing" role="status">{{ 'pickers.item.notFound' | t: { code } }}</span>
      }
    }
  `,
  styles: [
    PICKER_STYLES,
    `
      .row { display: flex; align-items: center; gap: 4px; min-inline-size: 0; }
      .box { flex: 1 1 auto; min-inline-size: 0; }
      .missing { display: block; margin-block-start: 4px; color: var(--mk-error); font: var(--mk-body-s); }
    `,
  ],
})
export class ItemPicker extends ValueControl<string | null> {
  private readonly i18n = inject(I18n);
  private readonly lookups = inject(Lookups);

  readonly value = model<string | null>(null);
  readonly inputId = input(uniqueId('mk-item'));
  readonly placeholder = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Items blocked for this use are shown disabled. */
  readonly purpose = input<'sale' | 'purchase' | null>(null);
  /** Shows a scan button that readies the field for a scan. */
  readonly scanButton = input(false, { transform: booleanAttribute });

  readonly picked = output<ItemDto | null>();
  readonly scanned = output<ItemScan>();
  readonly notFound = output<string>();

  readonly current = signal<ItemDto | null>(null);
  protected readonly missing = signal<string | null>(null);
  private readonly box = viewChild<MkAutocomplete<string>>('box');
  private readonly records = new Map<string, ItemDto>();
  private sequence = 0;

  protected readonly selectedOption = computed<SelectOption<string> | null>(() => {
    const item = this.current();
    return item ? this.option(item) : null;
  });

  constructor() {
    super();
    effect(() => {
      const id = this.value();
      untracked(() => void this.resolve(id));
    });
  }

  protected readonly searchFn = async (query: string): Promise<SelectOption<string>[]> => {
    if (!query.trim()) return [];
    const list = await this.lookups.searchItems(query);
    for (const item of list) this.records.set(item.id, item);
    return list.map((i) => this.option(i));
  };

  nameOf(item: ItemDto): string {
    return this.i18n.name(item);
  }

  /** Looks a code up exactly (typed in full, scanned, or given by a camera) and takes the item. */
  async scan(code: string): Promise<ItemScan | null> {
    this.missing.set(null);
    const found = await this.lookups.itemByCode(code).catch(() => null);
    if (!found) {
      this.missing.set(code);
      this.notFound.emit(code);
      return null;
    }
    const result = toScan(found);
    this.records.set(found.item.id, found.item);
    if (this.disabledFor(found.item)) {
      this.missing.set(code);
      this.notFound.emit(code);
      return null;
    }
    this.current.set(found.item);
    this.box()?.accept(this.option(found.item));
    this.commit(found.item.id);
    // The scan first: a line editor reads it when the item arrives.
    this.scanned.emit(result);
    this.picked.emit(found.item);
    return result;
  }

  focusForScan(): void {
    this.box()?.focus();
  }

  protected onValue(id: string | null): void {
    // Typing clears the value until a suggestion is taken; keep the form in step.
    if (id === null && this.value() !== null) {
      this.commit(null);
      this.current.set(null);
      this.picked.emit(null);
    }
  }

  protected onOption(option: SelectOption<string>): void {
    this.missing.set(null);
    const item = this.records.get(option.value) ?? null;
    this.current.set(item);
    this.commit(option.value);
    this.picked.emit(item);
  }

  private option(item: ItemDto): SelectOption<string> {
    return { value: item.id, label: this.nameOf(item), hint: item.code, disabled: this.disabledFor(item) };
  }

  private disabledFor(item: ItemDto): boolean {
    const purpose = this.purpose();
    return !item.isActive || item.isTemplate || (purpose === 'sale' && item.salesBlocked) || (purpose === 'purchase' && item.purchaseBlocked);
  }

  private async resolve(id: string | null): Promise<void> {
    const sequence = ++this.sequence;
    if (!id) {
      this.current.set(null);
      return;
    }
    if (this.current()?.id === id) return;
    const item = this.records.get(id) ?? (await this.lookups.item(id).catch(() => null));
    if (sequence === this.sequence && item) {
      this.records.set(id, item);
      this.current.set(item);
    }
  }
}

export function toScan(found: ItemLookupDto): ItemScan {
  return { item: found.item, unitId: found.unit.unitId, quantity: found.scale ? (found.baseQuantity ?? null) : null, code: found.code };
}

/**
 * A unit of measure of one item (P9: the base unit plus purchase and sales units with their factor,
 * a carton = 12 packs). The item's units come from the shared cache (`itemId`) or are given (`units`).
 */
@Component({
  selector: 'mk-unit-picker',
  imports: [MkSelect, MkOptionTemplate, QuantityPipe, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => UnitPicker), multi: true }],
  template: `
    @if (readonly()) {
      <span class="mk-picker-text" [id]="inputId()">{{ chosenLabel() || '—' }}</span>
    } @else {
      <mk-select
        [inputId]="inputId()"
        [value]="value()"
        (valueChange)="choose($any($event))"
        [options]="options()"
        [placeholder]="placeholder() ?? ('pickers.unit.placeholder' | t)"
        [ariaLabel]="ariaLabel()"
        [disabled]="isDisabled() || options().length === 0"
        (closed)="touch()"
      >
        <ng-template mkOption let-option>
          <span class="mk-picker-option">
            <span class="name">{{ option.label }}</span>
            @if (factorOf($any(option.value)); as factor) {
              <span class="detail"><bdi dir="ltr">× {{ factor | mkQty }}</bdi></span>
            }
          </span>
        </ng-template>
      </mk-select>
    }
  `,
  styles: PICKER_STYLES,
})
export class UnitPicker extends ValueControl<string | null> {
  private readonly i18n = inject(I18n);
  private readonly lookups = inject(Lookups);

  readonly value = model<string | null>(null);
  readonly inputId = input(uniqueId('mk-unit'));
  readonly itemId = input<string | null>(null);
  /** The item's units when the page already has them (else read through `itemId`). */
  readonly units = input<readonly ItemUnitDto[] | null>(null);
  readonly placeholder = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly picked = output<ItemUnitDto | null>();

  private readonly loaded = signal<readonly ItemUnitDto[]>([]);
  protected readonly list = computed(() => this.units() ?? this.loaded());
  protected readonly options = computed<SelectOption<string>[]>(() =>
    this.list().map((u) => ({ value: u.unitId, label: this.i18n.name(u), hint: u.code })),
  );
  protected readonly chosenLabel = computed(() => {
    const unit = this.list().find((u) => u.unitId === this.value());
    return unit ? this.i18n.name(unit) : '';
  });

  constructor() {
    super();
    effect(() => {
      const id = this.itemId();
      const given = this.units();
      untracked(() => {
        if (given || !id) {
          this.loaded.set([]);
          return;
        }
        void this.lookups.item(id).then((item) => {
          if (this.itemId() === id) this.loaded.set(item?.units ?? []);
        });
      });
    });
  }

  protected factorOf(unitId: string): number | null {
    const unit = this.list().find((u) => u.unitId === unitId);
    return unit && !unit.isBase ? unit.factor : null;
  }

  protected choose(id: string | null): void {
    this.commit(id);
    this.picked.emit(this.list().find((u) => u.unitId === id) ?? null);
  }
}
