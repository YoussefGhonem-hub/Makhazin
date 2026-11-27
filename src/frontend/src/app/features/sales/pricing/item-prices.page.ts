import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { ItemPriceInfo } from '../../../core/api/api-sales.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { AmountPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { ItemPicker, UnitPicker } from '../../../shared/pickers/item-picker';
import { CurrencyPicker } from '../../../shared/pickers/money-pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MkSwitch } from '../../../shared/ui/switch';
import { SALES_MODULE } from '../sales.access';
import { SalesNames } from '../shared/sales-names';

/**
 * An item's own sales prices (ADR 0014 §3, the resolution's last fallback): per currency and unit, with its minimum price — what a line
 * gets when no price list prices it. Pick the item, then add, change or remove its prices.
 */
@Component({
  selector: 'mk-sales-item-prices-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, AmountPipe, Page, ItemPicker, UnitPicker, CurrencyPicker, MkButton, MkIconButton, MkDialog, MkDialogFooter, MkNumberInput, MkSwitch, Field, Badge, Icon, EmptyState, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.itemPrices.title' | t" [subtitle]="'sales.itemPrices.subtitle' | t">
      <a mkActions mkButton="text" routerLink="/sales/price-check"><mk-icon name="calculator" />{{ 'sales.priceCheck.title' | t }}</a>
      <div class="toolbar">
        <mk-field for="ip-item" [label]="'lines.item' | t">
          <mk-item-picker inputId="ip-item" [formControl]="picked" purpose="sale" scanButton (picked)="load()" />
        </mk-field>
        @if (picked.value && canEdit()) {
          <button type="button" mkButton="filled" (click)="edit(null)"><mk-icon name="plus" />{{ 'sales.itemPrices.add' | t }}</button>
        }
      </div>

      @if (!picked.value) {
        <mk-empty-state [title]="'sales.itemPrices.pickTitle' | t" [message]="'sales.itemPrices.pick' | t" />
      } @else if (loading()) {
        <mk-skeleton height="160px" radius="18px" />
      } @else if (error()) {
        <p class="empty" role="alert">{{ error() }} <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.retry' | t }}</button></p>
      } @else if (!prices().length) {
        <mk-empty-state [title]="'sales.itemPrices.noneTitle' | t" [message]="'sales.itemPrices.none' | t" [actionLabel]="canEdit() ? ('sales.itemPrices.add' | t) : null" (action)="edit(null)" />
      } @else {
        <div class="table-wrap mk-panel panel">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ 'sales.doc.currency' | t }}</th>
                <th scope="col">{{ 'lines.unit' | t }}</th>
                <th scope="col" class="num">{{ 'lines.unitPrice' | t }}</th>
                <th scope="col" class="num">{{ 'sales.priceLists.minimumPrice' | t }}</th>
                <th scope="col">{{ 'sales.doc.pricesIncludeTax' | t }}</th>
                <th scope="col"><span class="mk-visually-hidden">{{ 'common.actions' | t }}</span></th>
              </tr>
            </thead>
            <tbody>
              @for (p of prices(); track p.id) {
                <tr>
                  <td><bdi dir="ltr">{{ p.currencyCode }}</bdi></td>
                  <td>{{ p.unitId ? names.unitCode(p.itemId, p.unitId) : ('sales.itemPrices.baseUnit' | t) }}</td>
                  <td class="num"><bdi dir="ltr" class="mk-num">{{ p.price | mkAmount: p.currencyCode }}</bdi></td>
                  <td class="num">
                    @if (p.minimumPrice !== null) {
                      <bdi dir="ltr" class="mk-num">{{ p.minimumPrice | mkAmount: p.currencyCode }}</bdi>
                    } @else {
                      —
                    }
                  </td>
                  <td>
                    @if (p.pricesIncludeTax) {
                      <mk-badge tone="info">{{ 'common.yes' | t }}</mk-badge>
                    }
                  </td>
                  <td class="num">
                    @if (canEdit()) {
                      <span class="row-actions">
                        <button type="button" mkIconButton [label]="'common.edit' | t" (click)="edit(p)"><mk-icon name="pencil" /></button>
                        <button type="button" mkIconButton [label]="'common.delete' | t" (click)="remove(p)"><mk-icon name="trash" /></button>
                      </span>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="'sales.itemPrices.editTitle' | t" width="30rem">
      <form id="mk-item-price" class="stack" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="ip-currency" [label]="'sales.doc.currency' | t" [control]="form.controls.currencyCode" required>
          <mk-currency-picker inputId="ip-currency" formControlName="currencyCode" />
        </mk-field>
        <mk-field for="ip-unit" [label]="'lines.unit' | t" [hint]="'sales.itemPrices.unitHint' | t">
          <mk-unit-picker inputId="ip-unit" formControlName="unitId" [itemId]="picked.value" />
        </mk-field>
        <mk-field for="ip-price" [label]="'lines.unitPrice' | t" [control]="form.controls.price" required>
          <mk-number-input inputId="ip-price" formControlName="price" [min]="0" [fractionDigits]="4" />
        </mk-field>
        <mk-field for="ip-min" [label]="'sales.priceLists.minimumPrice' | t" [control]="form.controls.minimumPrice" [hint]="'sales.itemPrices.minimumHint' | t">
          <mk-number-input inputId="ip-min" formControlName="minimumPrice" [min]="0" [fractionDigits]="4" />
        </mk-field>
        <mk-switch formControlName="pricesIncludeTax" [label]="'sales.doc.pricesIncludeTax' | t" />
        @if (saveError()) {
          <p class="empty" role="alert">{{ saveError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-item-price" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styleUrl: './pricing.scss',
})
export class ItemPricesPage {
  private readonly api = inject(SalesApi);
  private readonly session = inject(SessionService);
  protected readonly names = inject(SalesNames);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);

  /** `?item=<id>`: opens on that item. */
  readonly item = input<string | null>(null);

  protected readonly picked = new FormControl<string | null>(null);
  protected readonly prices = signal<ItemPriceInfo[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly editing = signal(false);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly canEdit = computed(() => this.session.can('sa.priceLists.edit', SALES_MODULE));
  protected readonly form = inject(FormBuilder).nonNullable.group({
    currencyCode: new FormControl<string | null>(null, Validators.required),
    unitId: new FormControl<string | null>(null),
    price: new FormControl<number | null>(null, [Validators.required, Validators.min(0)]),
    minimumPrice: new FormControl<number | null>(null, Validators.min(0)),
    pricesIncludeTax: [false],
  });

  constructor() {
    effect(() => {
      const id = this.item();
      untracked(() => {
        if (id && id !== this.picked.value) {
          this.picked.setValue(id);
          void this.load();
        }
      });
    });
  }

  protected async load(): Promise<void> {
    const id = this.picked.value;
    if (!id) return;
    void this.router.navigate([], { queryParams: { item: id }, replaceUrl: true });
    this.loading.set(true);
    this.error.set(null);
    try {
      await this.names.loadItems([id]);
      this.prices.set(await this.api.itemPrices(id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected edit(p: ItemPriceInfo | null): void {
    this.saveError.set(null);
    this.form.reset({ currencyCode: p?.currencyCode ?? null, unitId: p?.unitId ?? null, price: p?.price ?? null, minimumPrice: p?.minimumPrice ?? null, pricesIncludeTax: p?.pricesIncludeTax ?? false });
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    const itemId = this.picked.value;
    if (!itemId || this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.saving.set(true);
    this.saveError.set(null);
    try {
      await this.api.saveItemPrice({ itemId, currencyCode: v.currencyCode!, unitId: v.unitId, price: v.price!, minimumPrice: v.minimumPrice, pricesIncludeTax: v.pricesIncludeTax });
      this.editing.set(false);
      this.notify.success('sales.masters.saved');
      await this.load();
    } catch (failure) {
      this.saveError.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove(p: ItemPriceInfo): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'sales.itemPrices.deleteTitle', messageKey: 'sales.itemPrices.deleteText', params: { currency: p.currencyCode }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteItemPrice(p.id);
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
