import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { PermissionCatalogDto, PermissionResourceDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Badge } from '../../../shared/ui/chips';
import { MkCheckbox } from '../../../shared/ui/checkbox';

/** The matrix columns, in SPEC §4.1 order. Keys are `{resource}.{action}`. */
export const ACTIONS = ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'] as const;

interface MatrixGroup {
  key: string;
  label: string;
  rows: PermissionResourceDto[];
}

/**
 * The permission matrix (P2): screens × actions (View, Create, Edit, Approve, Post, Cancel, Print,
 * Export), grouped as the catalog groups them; a cell exists only where the screen supports the
 * action. A row toggle switches the whole screen. Read-only for the General Manager, who holds
 * everything (`grantsAll`).
 */
@Component({
  selector: 'mk-permission-matrix',
  imports: [FormsModule, MkCheckbox, TranslatePipe, NamePipe, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="scroll" role="region" [attr.aria-label]="'roles.matrix' | t" tabindex="0">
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
              <tr [class.off]="!moduleOn(row)">
                <th scope="row" class="resource">
                  <label class="row-toggle">
                    <mk-checkbox
                      [inputId]="'row-' + row.key"
                      [value]="rowState(row) === 'all'"
                      [indeterminate]="rowState(row) === 'some'"
                      [disabled]="readOnly()"
                      (valueChange)="toggleRow(row, $event)"
                      [ariaLabel]="'roles.toggleScreen' | t: { screen: (row | mkName) }"
                    />
                    <span dir="auto">{{ row | mkName }}</span>
                  </label>
                  @if (!moduleOn(row)) {
                    <mk-badge>{{ 'roles.moduleOff' | t }}</mk-badge>
                  }
                </th>
                @for (action of actions; track action) {
                  <td class="cell">
                    @if (row.actions.includes(action)) {
                      <mk-checkbox
                        [inputId]="row.key + '.' + action"
                        [value]="isOn(row.key + '.' + action)"
                        [disabled]="readOnly()"
                        (valueChange)="toggle(row.key + '.' + action, $event)"
                        [ariaLabel]="(row | mkName) + ' · ' + ('roles.actions.' + action | t)"
                      />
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
    .cell { text-align: center; border-block-end: 1px solid var(--mk-outline-variant); padding: 6px 4px; }
    .na { color: var(--mk-outline-variant); }
    tr.off .resource span { color: var(--mk-on-surface-variant); }
  `,
})
export class PermissionMatrix {
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  readonly catalog = input.required<PermissionCatalogDto>();
  readonly selected = input.required<Set<string>>();
  readonly readOnly = input(false);
  readonly changed = output<Set<string>>();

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

  protected moduleOn(row: PermissionResourceDto): boolean {
    return this.session.hasModule(row.moduleKey);
  }

  protected isOn(key: string): boolean {
    return this.selected().has(key);
  }

  protected rowState(row: PermissionResourceDto): 'all' | 'some' | 'none' {
    const keys = row.actions.map((a) => `${row.key}.${a}`);
    const on = keys.filter((k) => this.selected().has(k)).length;
    return on === 0 ? 'none' : on === keys.length ? 'all' : 'some';
  }

  protected toggle(key: string, on: boolean): void {
    const next = new Set(this.selected());
    if (on) next.add(key);
    else next.delete(key);
    // Any action needs View: ticking one turns View on, removing View clears the row.
    const [resource, action] = splitKey(key);
    if (on && action !== 'view' && this.resources().find((r) => r.key === resource)?.actions.includes('view')) {
      next.add(`${resource}.view`);
    }
    if (!on && action === 'view') {
      for (const k of [...next]) if (k.startsWith(`${resource}.`)) next.delete(k);
    }
    this.changed.emit(next);
  }

  protected toggleRow(row: PermissionResourceDto, on: boolean): void {
    const next = new Set(this.selected());
    for (const action of row.actions) {
      const key = `${row.key}.${action}`;
      if (on) next.add(key);
      else next.delete(key);
    }
    this.changed.emit(next);
  }
}

function splitKey(key: string): [string, string] {
  const index = key.lastIndexOf('.');
  return [key.slice(0, index), key.slice(index + 1)];
}
