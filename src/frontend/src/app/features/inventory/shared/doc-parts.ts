import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { EntryDto, LedgerEntryInfo } from '../../../core/api/api-inventory.types';
import { AmountPipe, DatePipe, DigitsPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Attachments } from '../../../shared/document/attachments';
import { Chatter } from '../../../shared/document/chatter';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { Icon } from '../../../shared/ui/icon/icon';
import { InvNames } from './inv-names';

/** The banners above a document's header: someone else saved it, why it was cancelled. */
@Component({
  selector: 'mk-inv-doc-banner',
  imports: [TranslatePipe, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (conflict()) {
      <div class="banner" role="alert">
        <mk-icon name="exclamation-triangle" [size]="18" />
        <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
        <button type="button" mkButton="text" size="sm" (click)="reload.emit()">{{ 'common.reload' | t }}</button>
      </div>
    }
    @if (reason(); as text) {
      <div class="banner info"><mk-icon name="info-circle" [size]="18" /><span>{{ 'inventory.document.cancelledBecause' | t: { reason: text } }}</span></div>
    }
  `,
  styles: `
    :host { display: grid; gap: 12px; }
    :host:empty { display: none; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner.info { background: var(--mk-info); color: var(--mk-on-info); }
    .banner span { flex: 1; }
  `,
})
export class InvDocBanner {
  readonly conflict = input(false);
  readonly reason = input<string | null>(null);
  readonly reload = output<void>();
}

/** The side of a document: attachments and the timeline, or a hint while it is not saved yet. */
@Component({
  selector: 'mk-inv-doc-aside',
  imports: [TranslatePipe, Attachments, Chatter],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (entityId(); as id) {
      @if (attachments()) {
        <mk-attachments [entityType]="entityType()" [entityId]="id" [readonly]="readonly()" (changed)="chatter()?.reload()" />
      }
      <mk-chatter #timeline [entityType]="entityType()" [entityId]="id" />
    } @else {
      <p class="hint">{{ 'inventory.document.saveFirst' | t }}</p>
    }
  `,
  styles: `
    :host { display: grid; gap: 24px; align-content: start; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class InvDocAside {
  protected readonly chatter = viewChild<Chatter>('timeline');
  readonly entityType = input.required<string>();
  readonly entityId = input<string | null>(null);
  readonly readonly = input(false);
  readonly attachments = input(true);

  async reload(): Promise<void> {
    await this.chatter()?.reload();
  }
}

/**
 * What a posted document wrote: its stock movements (the stock ledger) and its journal entries. The cost column shows only with the cost
 * permission, and when the server sent it.
 */
@Component({
  selector: 'mk-inv-postings',
  imports: [RouterLink, TranslatePipe, QuantityPipe, AmountPipe, DatePipe, DigitsPipe, SensitiveDirective, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (entries().length) {
      <section class="panel" aria-labelledby="inv-entries">
        <h2 id="inv-entries"><mk-icon name="boxes" [size]="18" />{{ 'inventory.document.movements' | t }}</h2>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ 'inventory.fields.entry' | t }}</th>
                <th scope="col">{{ 'inventory.fields.date' | t }}</th>
                <th scope="col">{{ 'inventory.fields.item' | t }}</th>
                <th scope="col">{{ 'inventory.fields.location' | t }}</th>
                <th scope="col">{{ 'inventory.fields.tracking' | t }}</th>
                <th scope="col" class="num">{{ 'inventory.fields.quantity' | t }}</th>
                <th scope="col" class="num" *mkSensitive="SENSITIVE.viewCost; of: entries(); field: 'costAmount'">{{ 'inventory.fields.cost' | t }}</th>
              </tr>
            </thead>
            <tbody>
              @for (e of entries(); track e.id) {
                <tr>
                  <td><bdi dir="ltr">{{ e.entryNumber | mkDigits }}</bdi></td>
                  <td>{{ e.date | mkDate }}</td>
                  <td>
                    <a [routerLink]="['/inventory/items', e.itemId]"><bdi dir="ltr">{{ names.itemCode(e.itemId) }}</bdi></a>
                    <span class="name" dir="auto">{{ names.itemName(e.itemId) }}</span>
                  </td>
                  <td><bdi dir="ltr">{{ names.warehouse(e.warehouseId)?.code }} / {{ names.locationCode(e.locationId) }}</bdi></td>
                  <td><bdi dir="ltr">{{ e.batchNumber ?? e.serialNumber ?? '—' }}</bdi></td>
                  <td class="num"><bdi dir="ltr" class="mk-num" [class.out]="e.quantity < 0">{{ e.quantity | mkQty }}</bdi></td>
                  <td class="num" *mkSensitive="SENSITIVE.viewCost; of: entries(); field: 'costAmount'"><bdi dir="ltr" class="mk-num">{{ e.costAmount | mkAmount: currency() }}</bdi></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }
    @if (ledger().length) {
      <section class="panel" aria-labelledby="inv-journal">
        <h2 id="inv-journal"><mk-icon name="book-open" [size]="18" />{{ 'inventory.document.journal' | t }}</h2>
        <ul class="journal">
          @for (j of ledger(); track j.entryId) {
            <li>
              @if (canEntries()) {
                <a class="strong" [routerLink]="['/accounting/entries', j.entryId]"><bdi dir="ltr">{{ j.entryNumber | mkDigits }}</bdi></a>
              } @else {
                <bdi dir="ltr" class="strong">{{ j.entryNumber | mkDigits }}</bdi>
              }
              <span>{{ j.date | mkDate }}</span>
              @if (j.reversalOfEntryId) {
                <span class="tag">{{ 'inventory.document.reversalEntry' | t }}</span>
              }
              <bdi dir="ltr" class="mk-num amount" *mkSensitive="SENSITIVE.viewCost">{{ j.totalDebitBase | mkAmount: currency() }}</bdi>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: 16px; }
    :host:empty { display: none; }
    .panel { padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); min-inline-size: 0; }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font: var(--mk-title-m); font-weight: 600; }
    .scroll { overflow-x: auto; }
    table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    .num { text-align: end; }
    .out { color: var(--mk-error); }
    .name { margin-inline-start: 8px; color: var(--mk-on-surface-variant); }
    a { color: var(--mk-primary); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .journal { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .journal li { display: flex; align-items: center; gap: 12px; padding: 6px 0; border-block-end: 1px solid var(--mk-outline-variant); font: var(--mk-body-m); }
    .strong { font-weight: 600; }
    .tag { padding: 2px 8px; border-radius: 999px; background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-label-m); }
    .amount { margin-inline-start: auto; }
  `,
})
export class InvPostings {
  protected readonly names = inject(InvNames);
  protected readonly SENSITIVE = SENSITIVE;
  private readonly session = inject(SessionService);
  /** The accounting module's entry page: the lines, and a way back to the source. */
  protected readonly canEntries = computed(() => this.session.can('gl.reports.view', 'accounting'));

  readonly entries = input<readonly EntryDto[]>([]);
  readonly ledger = input<readonly LedgerEntryInfo[]>([]);
  readonly currency = input('EGP');
  private readonly itemIds = computed(() => this.entries().map((e) => e.itemId));

  constructor() {
    effect(() => {
      const ids = this.itemIds();
      untracked(() => {
        if (ids.length) void this.names.loadItems(ids);
        if (ids.length && !this.names.warehouses().length) void this.names.loadWarehouses();
      });
    });
  }
}
