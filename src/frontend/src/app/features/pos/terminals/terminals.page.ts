import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { TreasuryAccountDto } from '../../../core/api/api-treasury.types';
import type { WarehouseDto } from '../../../core/api/api-inventory.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { POS_MODULE } from '../pos.access';
import { posList } from '../shared/pos-list';
import { PosNames } from '../shared/pos-names';

interface TerminalRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  branchId: string;
  warehouseId: string;
  cashBoxId: string;
  requiresTrustedDevice: boolean;
  isActive: boolean;
  devices: number;
}

/** The terminals of the user's branches (P13, ADR 0015 §2) on the list engine: their branch, warehouse and cash box, and how many devices sell on them. */
@Component({
  selector: 'mk-pos-terminals-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkButton, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.terminals.title' | t" [subtitle]="'pos.terminals.hint' | t">
      <a *mkCan="'pos.terminals.create'; module: module" mkActions mkButton="filled" routerLink="/pos/terminals/new"><mk-icon name="plus" />{{ 'pos.terminals.new' | t }}</a>
      <mk-data-grid
        gridId="pos.terminals"
        [source]="list"
        [emptyTitle]="'pos.terminals.empty' | t"
        [emptyMessage]="'pos.terminals.emptyHint' | t"
        [emptyActionLabel]="session.can('pos.terminals.create', module) ? ('pos.terminals.new' | t) : null"
        (emptyAction)="router.navigateByUrl('/pos/terminals/new')"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="requiresTrustedDevice" let-row>
          @if ($any(row).requiresTrustedDevice) {
            <mk-badge tone="info"><mk-icon name="shield-check" [size]="13" />{{ 'pos.terminals.trusted' | t }}</mk-badge>
          } @else {
            <span class="muted">—</span>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.muted { color: var(--mk-on-surface-variant); }`,
})
export class TerminalsPage {
  protected readonly router = inject(Router);
  protected readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly names = inject(PosNames);
  private readonly lookups = inject(Lookups);
  protected readonly module = POS_MODULE;

  private readonly warehouses = signal<readonly WarehouseDto[]>([]);
  private readonly boxes = signal<readonly TreasuryAccountDto[]>([]);

  protected readonly list = posList<TerminalRow>('pos.terminals', {
    columns: {
      code: { ltr: true, width: '120px', mobile: 'meta' },
      nameAr: { value: (r) => this.i18n.name(r), mobile: 'title' },
      nameEn: { hidden: true },
      branchId: { value: (r) => this.names.branchName(r.branchId) || '—', mobile: 'subtitle' },
      warehouseId: { value: (r) => this.named(this.warehouses(), r.warehouseId) },
      cashBoxId: { value: (r) => this.named(this.boxes(), r.cashBoxId) },
      requiresTrustedDevice: { type: 'custom', width: '150px' },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
      devices: { width: '100px', align: 'end' },
    },
  });

  constructor() {
    void this.list.load();
    // Names of the warehouses and cash boxes, as far as the user may read them (the codes otherwise).
    void this.lookups.warehouses(null).then((w) => this.warehouses.set(w), () => undefined);
    void this.lookups.treasuryAccounts(null).then((t) => this.boxes.set(t), () => undefined);
  }

  private named(list: readonly { id: string; code: string; nameAr: string; nameEn: string }[], id: string): string {
    const found = list.find((x) => x.id === id);
    return found ? `${found.code} · ${this.i18n.name(found)}` : '—';
  }

  protected open(row: TerminalRow): void {
    void this.router.navigate(['/pos/terminals', row.id]);
  }
}
