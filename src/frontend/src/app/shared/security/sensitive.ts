import { Directive, Injectable, TemplateRef, ViewContainerRef, effect, inject, input } from '@angular/core';
import { SessionService } from '../../core/session/session.service';

/**
 * Sensitive data (SPEC §4.1): cost, margin, purchase prices and treasury balances. For a user
 * without the permission (core/session/permission-keys.ts `SENSITIVE`) the backend leaves the
 * marked properties out of its JSON (`[SensitiveField]`: the key is absent, not null) and drops the
 * columns from server lists and exports. Screens hide the column or field too — never a blank:
 *
 * - grids: give the column `sensitive: SENSITIVE.viewCost` (`<mk-data-grid>` and `<mk-line-editor>`
 *   drop it, and also when no row carries the field);
 * - fields and totals: `*mkSensitive="SENSITIVE.viewCost; of: doc; field: 'costTotalBase'"`;
 * - code: `sensitive.shown(SENSITIVE.viewMargin, 'marginBase', rows)`.
 */
export function hasField(record: object | null | undefined, field: string): boolean {
  return !!record && Object.prototype.hasOwnProperty.call(record, field);
}

@Injectable({ providedIn: 'root' })
export class SensitiveFields {
  private readonly session = inject(SessionService);

  /** May the user see what this permission guards (no permission: yes)? */
  can(permission: string | null | undefined): boolean {
    return !permission || this.session.can(permission);
  }

  /**
   * Whether a guarded field shows: the user holds the permission and, when records are given, at
   * least one carries the field (an empty list does not hide it).
   */
  shown(permission: string | null | undefined, field?: string | null, records?: readonly object[] | object | null): boolean {
    if (!this.can(permission)) return false;
    if (!field || records === undefined || records === null) return true;
    const list = Array.isArray(records) ? records : [records];
    return list.length === 0 || list.some((r) => hasField(r, field));
  }

  /** The columns to show: those marked `sensitive` stay only when {@link shown} for the rows. */
  columns<C extends { field: string; sensitive?: string | null }>(columns: readonly C[], rows?: readonly object[] | null): C[] {
    return columns.filter((c) => !c.sensitive || this.shown(c.sensitive, c.field, rows ?? null));
  }
}

/**
 * Shows its content only when the user may see a sensitive field and the record carries it:
 *
 * ```html
 * <div *mkSensitive="SENSITIVE.viewMargin; of: doc; field: 'marginBase'">{{ doc.marginBase | mkMoney: base }}</div>
 * <th *mkSensitive="'sensitive.viewCost'">…</th>
 * ```
 */
@Directive({ selector: '[mkSensitive]' })
export class SensitiveDirective {
  private readonly sensitive = inject(SensitiveFields);
  private readonly template = inject(TemplateRef<unknown>);
  private readonly container = inject(ViewContainerRef);

  readonly mkSensitive = input<string | null | undefined>();
  readonly mkSensitiveOf = input<object | readonly object[] | null | undefined>(undefined);
  readonly mkSensitiveField = input<string | null | undefined>(null);

  private shown: boolean | null = null;

  constructor() {
    effect(() => {
      const of = this.mkSensitiveOf();
      const allowed = this.sensitive.shown(this.mkSensitive(), this.mkSensitiveField(), of === undefined ? null : of);
      if (allowed === this.shown) return;
      this.shown = allowed;
      this.container.clear();
      if (allowed) this.container.createEmbeddedView(this.template);
    });
  }
}
