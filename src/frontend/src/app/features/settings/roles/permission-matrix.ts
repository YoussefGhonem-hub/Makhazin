import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { PermissionCatalogDto, PermissionResourceDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Badge } from '../../../shared/ui/chips';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkTooltip } from '../../../shared/ui/tooltip';
import { toggleAllow, toggleDeny, toggleRow, type MatrixSelection } from './matrix-rules';

/** The matrix columns, in SPEC §4.1 order. Keys are `{resource}.{action}`. */
export const ACTIONS = ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'] as const;

interface MatrixGroup {
  key: string;
  label: string;
  rows: PermissionResourceDto[];
}

/**
 * The permission matrix (P2, ADR 0012 §1–§2): screens × actions (View, Create, Edit, Approve, Post,
 * Cancel, Print, Export), grouped as the catalog groups them; a cell exists only where the screen
 * supports the action. A row toggle switches the whole screen.
 *
 * Two modes: **allow** ticks what the role may do; **deny** marks explicit denies, which win over any
 * allow the holder gets from another role (a denied cell shows a red mark in both modes). Owner-only
 * screens are locked for every role but the Account Owner. `defaults` (when known) marks the cells a
 * predefined role receives by default. Read-only for the roles that hold everything.
 */
@Component({
  selector: 'mk-permission-matrix',
  imports: [FormsModule, MkCheckbox, TranslatePipe, NamePipe, Badge, Icon, MkTooltip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scroll" role="region" [attr.aria-label]="'roles.matrix' | t" tabindex="0" [class.deny-mode]="mode() === 'deny'">
      <table class="matrix">
        <thead>
          <tr>
            <th scope="col" class="resource-col">{{ 'roles.screen' | t }}</th>
            @for (action of actions; track action) {
              <th scope="col" class="action-col">{{ 'roles.actions.' + action | t }}</th>
            }
          </tr>
        </thead>
        @for (group of groups(); track group.key) {
          <tbody>
            <tr class="group-row">
              <th scope="colgroup" [attr.colspan]="actions.length + 1">{{ group.label }}</th>
            </tr>
            @for (row of group.rows; track row.key) {
              <tr [class.off]="!moduleOn(row)" [class.owner-only]="row.ownerOnly">
                <th scope="row" class="resource">
                  @if (locked(row)) {
                    <span class="row-toggle">
                      <mk-icon name="lock" [size]="16" class="lock" [mkTooltip]="'access.roles.ownerOnlyHint' | t" />
                      <span dir="auto">{{ row | mkName }}</span>
                    </span>
                  } @else {
                    <label class="row-toggle">
                      <mk-checkbox
                        [inputId]="'row-' + row.key"
                        [value]="rowState(row) === 'all'"
                        [indeterminate]="rowState(row) === 'some'"
                        [disabled]="rowDisabled()"
                        (valueChange)="onRow(row, $event)"
                        [ariaLabel]="(mode() === 'deny' ? 'access.roles.denyScreen' : 'roles.toggleScreen') | t: { screen: (row | mkName) }"
                      />
                      <span dir="auto">{{ row | mkName }}</span>
                    </label>
                  }
                  @if (row.ownerOnly) {
                    <mk-badge tone="attention">{{ 'access.roles.ownerOnly' | t }}</mk-badge>
                  }
                  @if (!moduleOn(row)) {
                    <mk-badge>{{ 'roles.moduleOff' | t }}</mk-badge>
                  }
                </th>
                @for (action of actions; track action) {
                  <td class="cell" [class.is-default]="isDefault(row.key + '.' + action)">
                    @if (row.actions.includes(action)) {
                      @let key = row.key + '.' + action;
                      @if (locked(row)) {
                        <span class="na" aria-hidden="true">·</span>
                      } @else if (mode() === 'deny') {
                        <button
                          type="button"
                          class="deny"
                          [class.on]="isDenied(key)"
                          [attr.aria-pressed]="isDenied(key)"
                          [disabled]="denyReadOnly()"
                          [attr.aria-label]="'access.roles.denyCell' | t: { screen: (row | mkName), action: ('roles.actions.' + action | t) }"
                          (click)="onDeny(key)"
                        >
                          <mk-icon [name]="isDenied(key) ? 'ban' : 'circle'" [size]="16" />
                        </button>
                      } @else if (isDenied(key)) {
                        <span class="denied" role="img" [attr.aria-label]="'access.roles.deniedCell' | t: { screen: (row | mkName), action: ('roles.actions.' + action | t) }" [mkTooltip]="'access.roles.deniedHint' | t">
                          <mk-icon name="ban" [size]="16" />
                        </span>
                      } @else {
                        <mk-checkbox
                          [inputId]="key"
                          [value]="isOn(key)"
                          [disabled]="readOnly()"
                          (valueChange)="onAllow(key, $event)"
                          [ariaLabel]="(row | mkName) + ' · ' + ('roles.actions.' + action | t)"
                        />
                      }
                    } @else {
                      <span class="na" aria-hidden="true">—</span>
                    }
                  </td>
                }
              </tr>
            }
          </tbody>
        }
      </table>
    </div>
  `,
  styles: `
    .scroll { overflow-x: auto; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); }
    .matrix { inline-size: 100%; border-collapse: separate; border-spacing: 0; font: var(--mk-body); }
    thead th {
      position: sticky;
      inset-block-start: 0;
      background: var(--mk-panel);
      color: var(--mk-on-surface-variant);
      font: var(--mk-label-m);
      padding: 10px 8px;
      border-block-end: 1px solid var(--mk-outline-variant);
      white-space: nowrap;
    }
    .resource-col { text-align: start; min-inline-size: 220px; }
    .action-col { inline-size: 76px; text-align: center; }
    .group-row th {
      text-align: start;
      padding: 10px 12px 6px;
      font: var(--mk-title-s);
      color: var(--mk-primary);
      background: var(--mk-surface-container);
    }
    tbody tr:not(.group-row):hover { background: var(--mk-hover-layer); }
    .resource {
      display: flex;
      align-items: center;
      gap: 8px;
      text-align: start;
      font-weight: 400;
      padding: 6px 12px;
      border-block-end: 1px solid var(--mk-outline-variant);
      min-block-size: 44px;
    }
    .row-toggle { display: inline-flex; align-items: center; gap: 10px; cursor: pointer; }
    .lock { color: var(--mk-on-surface-variant); inline-size: 20px; display: inline-grid; place-items: center; }
    .cell { position: relative; text-align: center; border-block-end: 1px solid var(--mk-outline-variant); padding: 6px 4px; }
    .cell.is-default::after {
      content: '';
      position: absolute;
      inset-block-start: 6px;
      inset-inline-end: 10px;
      inline-size: 5px;
      block-size: 5px;
      border-radius: 50%;
      background: var(--mk-primary);
    }
    .na { color: var(--mk-outline-variant); }
    tr.off .resource span { color: var(--mk-on-surface-variant); }
    .denied { display: inline-grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: 8px; color: var(--mk-on-danger); background: var(--mk-danger); }
    .deny {
      display: inline-grid;
      place-items: center;
      inline-size: 32px;
      block-size: 32px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--mk-outline);
      cursor: pointer;
      transition: background var(--mk-fast) var(--mk-ease-standard), color var(--mk-fast) var(--mk-ease-standard);
    }
    .deny:hover:not(:disabled) { background: var(--mk-hover-layer); }
    .deny.on { color: var(--mk-on-danger); background: var(--mk-danger); }
    .deny:disabled { cursor: default; opacity: 0.6; }
    @media (prefers-reduced-motion: reduce) { .deny { transition: none; } }
  `,
})
export class PermissionMatrix {
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  readonly catalog = input.required<PermissionCatalogDto>();
  /** The allows. */
  readonly selected = input.required<Set<string>>();
  /** The explicit denies. */
  readonly denied = input<Set<string>>(new Set());
  /** `allow` ticks allows; `deny` marks explicit denies. */
  readonly mode = input<'allow' | 'deny'>('allow');
  /** No change to the allows (a role that holds everything, or no edit permission). */
  readonly readOnly = input(false);
  /** No change to the denies (the Account Owner, whom denies never reach, or no edit permission). */
  readonly denyReadOnly = input(false);
  /** The role holds the owner-only screens (the Account Owner): they are not locked. */
  readonly ownerRole = input(false);
  /** Today's default grants of a predefined role, marked with a dot; null when unknown. */
  readonly defaults = input<ReadonlySet<string> | null>(null);
  readonly changed = output<Set<string>>();
  readonly deniedChange = output<Set<string>>();

  protected readonly actions = ACTIONS;

  /** The catalog's actions arrive as enum names (`View`); permission keys use them in lower case. */
  private readonly resources = computed(() =>
    this.catalog().resources.map((r) => ({ ...r, actions: r.actions.map((a) => a.toLowerCase()) })),
  );

  protected readonly groups = computed<MatrixGroup[]>(() => {
    const groups = new Map<string, MatrixGroup>();
    for (const resource of this.resources()) {
      const label = this.i18n.locale() === 'ar' ? resource.groupAr : resource.groupEn;
      const key = `${resource.groupEn}`;
      if (!groups.has(key)) groups.set(key, { key, label, rows: [] });
      groups.get(key)!.rows.push(resource);
    }
    return [...groups.values()];
  });

  protected readonly rowDisabled = computed(() => (this.mode() === 'deny' ? this.denyReadOnly() : this.readOnly()));

  private selection(): MatrixSelection {
    return { allows: this.selected(), denies: this.denied() };
  }

  protected moduleOn(row: PermissionResourceDto): boolean {
    return this.session.hasModule(row.moduleKey);
  }

  /** An owner-only screen: never anyone's but the Account Owner's. */
  protected locked(row: PermissionResourceDto): boolean {
    return row.ownerOnly && !this.ownerRole();
  }

  protected isOn(key: string): boolean {
    return this.selected().has(key);
  }

  protected isDenied(key: string): boolean {
    return this.denied().has(key);
  }

  protected isDefault(key: string): boolean {
    return this.defaults()?.has(key) ?? false;
  }

  protected rowState(row: PermissionResourceDto): 'all' | 'some' | 'none' {
    const set = this.mode() === 'deny' ? this.denied() : this.selected();
    const keys = row.actions.map((a) => `${row.key}.${a}`);
    const on = keys.filter((k) => set.has(k)).length;
    return on === 0 ? 'none' : on === keys.length ? 'all' : 'some';
  }

  protected onAllow(key: string, on: boolean): void {
    this.emit(toggleAllow(this.selection(), this.resources(), key, on));
  }

  protected onDeny(key: string): void {
    this.emit(toggleDeny(this.selection(), key, !this.denied().has(key)));
  }

  protected onRow(row: PermissionResourceDto, on: boolean): void {
    this.emit(toggleRow(this.selection(), row, this.mode(), on));
  }

  private emit(next: MatrixSelection): void {
    if (next.allows !== this.selected()) this.changed.emit(next.allows);
    if (next.denies !== this.denied()) this.deniedChange.emit(next.denies);
  }
}
