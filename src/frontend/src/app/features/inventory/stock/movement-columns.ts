import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../../../core/i18n/i18n.service';
import { DocumentTypes } from '../../../shared/document/document-types';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';

/** A row of the movements list (`inv.movements`). */
export interface MovementRow {
  id: string;
  entryNumber: number;
  postingDate: string;
  warehouseId: string;
  warehouseCode: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemNameEn: string;
  kind: string;
  quantity: number;
  batchNumber: string | null;
  serialNumber: string | null;
  sourceType: string;
  sourceId: string;
  sourceNumber: string | null;
  costAmount?: number;
}

/** A row that names a source document. */
export interface SourceRow {
  sourceType: string;
  sourceId: string;
  sourceNumber: string | null;
}

/** The item's name in the user's language (the lists carry both). */
export function itemNameColumn<T extends { itemName?: string; itemNameEn?: string }>(i18n: I18n): Partial<GridColumn<T>> {
  return { value: (r) => (i18n.locale() === 'ar' ? r.itemName : r.itemNameEn || r.itemName) ?? '', mobile: 'title' };
}

/** The usual adjustments of the movements list's columns. */
export function movementColumns<T extends MovementRow>(): Record<string, Partial<GridColumn<T>>> {
  return {
    entryNumber: { ltr: true, width: '110px', mobile: 'meta' },
    postingDate: { width: '130px', mobile: 'meta' },
    warehouseCode: { ltr: true, width: '120px' },
    itemCode: { ltr: true, width: '140px', mobile: 'meta' },
    kind: { mobile: 'subtitle' },
    quantity: { type: 'custom', width: '110px', mobile: 'status' },
    batchNumber: { ltr: true },
    serialNumber: { ltr: true },
    sourceNumber: { type: 'custom', ltr: true, mobile: 'meta' },
  };
}

/** The number of the document a row comes from, linked to it when the user can open it. */
@Component({
  selector: 'mk-inv-movement-link',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (route(); as url) {
      <a [routerLink]="url" (click)="$event.stopPropagation()"><bdi dir="ltr">{{ row().sourceNumber || name() }}</bdi></a>
    } @else {
      <bdi dir="ltr">{{ row().sourceNumber }}</bdi>
    }
    <span class="type">{{ name() }}</span>
  `,
  styles: `
    :host { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
    a { color: var(--mk-primary); text-decoration: none; font-weight: 500; }
    a:hover { text-decoration: underline; }
    .type { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class MovementLink {
  private readonly types = inject(DocumentTypes);
  readonly row = input.required<SourceRow>();
  protected readonly route = computed(() => (this.row().sourceId ? this.types.route(this.row().sourceType, this.row().sourceId) : null));
  protected readonly name = computed(() => this.types.name(this.row().sourceType));

  constructor() {
    void this.types.load().catch(() => undefined);
  }
}
