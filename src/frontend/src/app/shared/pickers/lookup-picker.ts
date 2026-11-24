import { Directive, booleanAttribute, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { ValueControl } from '../ui/control';
import { uniqueId } from '../ui/ids';
import { SelectOption, normalizeSearch } from '../ui/options';
import { Lookups } from '../lookups/lookups';

/** A record with a code and a bilingual name (accounts, partners, items, warehouses…). */
export interface CodedRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
}

/**
 * The look every picker shares: a searchable `mk-select` whose options and closed value show the
 * code (LTR, tabular) before the name in the current language, with an optional detail on the end;
 * read-only it is plain text. Used as the `template` of each picker component.
 */
export const PICKER_TEMPLATE = `
  @if (readonly()) {
    <span class="mk-picker-text" [id]="inputId()">
      @if (current(); as record) {
        @if (codeOf(record)) {
          <bdi dir="ltr" class="code">{{ codeOf(record) }}</bdi>
        }
        <span class="name">{{ nameOf(record) }}</span>
      } @else {
        <span class="none">—</span>
      }
    </span>
  } @else {
    <mk-select
      [inputId]="inputId()"
      [value]="value()"
      (valueChange)="choose($any($event))"
      [search]="searchFn"
      [selected]="selectedOptions()"
      [clearable]="clearable()"
      [placeholder]="placeholderText()"
      [ariaLabel]="ariaLabel()"
      [disabled]="isDisabled()"
      (closed)="touch()"
    >
      <ng-template mkOption let-option>
        <span class="mk-picker-option">
          @if (option.hint) {
            <bdi dir="ltr" class="code">{{ option.hint }}</bdi>
          }
          <span class="name">{{ option.label }}</span>
          @if (detailOf($any(option.value)); as detail) {
            <span class="detail">{{ detail }}</span>
          }
        </span>
      </ng-template>
      <ng-template mkSelected let-option>
        <span class="mk-picker-selected">
          @if (option.hint) {
            <bdi dir="ltr" class="code">{{ option.hint }}</bdi>
          }
          <span class="name">{{ option.label }}</span>
        </span>
      </ng-template>
    </mk-select>
  }
`;

export const PICKER_STYLES = `
  :host { display: block; min-inline-size: 0; }
  .mk-picker-text, .mk-picker-selected, .mk-picker-option { display: flex; align-items: baseline; gap: 8px; min-inline-size: 0; }
  .mk-picker-option { flex: 1 1 auto; }
  .mk-picker-text { padding-block: 4px; font: var(--mk-body); }
  .code { flex: none; font-variant-numeric: tabular-nums; color: var(--mk-on-surface-variant); }
  .name { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mk-picker-option .name { flex: 1 1 auto; }
  .detail { flex: none; max-inline-size: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  .none { color: var(--mk-on-surface-variant); }
`;

/**
 * The base of the searchable server pickers (DESIGN §13.2: our own kit, Angular forms, keyboard).
 * The value is the record's id; `(picked)` hands over the whole record (to fill the fields that
 * follow from it: a customer's currency, an item's units). The chosen id's label is resolved
 * through the shared {@link Lookups} cache, so a document full of pickers asks the server once.
 *
 * A picker implements `find(query)` (what the list shows for a search) and `byId(id)` (the record
 * of a value set from outside), and may override `option`, `detail` and `placeholderKey`.
 */
@Directive()
export abstract class LookupPicker<R extends { id: string }> extends ValueControl<string | null> {
  protected readonly i18n = inject(I18n);
  protected readonly lookups = inject(Lookups);
  protected readonly context = inject(BranchContext);

  readonly value = model<string | null>(null);
  readonly inputId = input(uniqueId('mk-picker'));
  /** Replaces the picker's own placeholder ("Choose an account…"). */
  readonly placeholder = input<string | null>(null);
  readonly clearable = input(false, { transform: booleanAttribute });
  readonly ariaLabel = input<string | null>(null);
  /** Shows the chosen record as text (a posted document). */
  readonly readonly = input(false, { transform: booleanAttribute });
  /** The record the user chose, or null when cleared. */
  readonly picked = output<R | null>();

  /** The record of the current value, once known. */
  readonly current = signal<R | null>(null);
  private readonly records = new Map<string, R>();
  private sequence = 0;

  /** The translation key of the default placeholder. */
  protected abstract readonly placeholderKey: string;
  /** The records for a search (lists filter locally, searches ask the server). */
  protected abstract find(query: string): Promise<readonly R[]>;
  /** The record of an id set from outside (null when it no longer exists). */
  protected abstract byId(id: string): Promise<R | null>;

  protected readonly placeholderText = computed(() => this.placeholder() ?? this.i18n.t(this.placeholderKey));
  protected readonly selectedOptions = computed<SelectOption<string>[]>(() => {
    const record = this.current();
    return record ? [this.option(record)] : [];
  });

  constructor() {
    super();
    effect(() => {
      const id = this.value();
      untracked(() => void this.resolve(id));
    });
  }

  /** What the list shows for a search (bound to the select's `search`). */
  protected readonly searchFn = async (query: string): Promise<SelectOption<string>[]> => {
    const list = await this.find(query);
    for (const record of list) this.records.set(record.id, record);
    return list.map((r) => this.option(r));
  };

  /** A choice in the list (or Clear). */
  protected choose(id: string | null): void {
    this.commit(id);
    const record = id ? (this.records.get(id) ?? null) : null;
    this.current.set(record);
    this.picked.emit(record);
  }

  codeOf(record: R): string {
    return (record as unknown as Partial<CodedRecord>).code ?? '';
  }

  nameOf(record: R): string {
    return this.i18n.name(record as unknown as Partial<CodedRecord>);
  }

  protected option(record: R): SelectOption<string> {
    return { value: record.id, label: this.nameOf(record), hint: this.codeOf(record) || undefined, disabled: this.disabledOption(record) };
  }

  /** Secondary text on the end of an option (a tax number, a currency). */
  protected detail(record: R): string | null {
    void record;
    return null;
  }

  /** A record shown but not choosable (blocked, a group account in a postable-only list). */
  protected disabledOption(record: R): boolean {
    void record;
    return false;
  }

  protected readonly detailOf = (id: string): string | null => {
    const record = this.records.get(id);
    return record ? this.detail(record) : null;
  };

  /** The company the picker works in: given, else the one of the branch the user works in. */
  protected companyOf(given: string | null | undefined): string | null {
    return given ?? this.context.company()?.id ?? null;
  }

  private async resolve(id: string | null): Promise<void> {
    const sequence = ++this.sequence;
    if (!id) {
      this.current.set(null);
      return;
    }
    if (this.current()?.id === id) return;
    const known = this.records.get(id);
    if (known) {
      this.current.set(known);
      return;
    }
    try {
      const record = await this.byId(id);
      if (sequence !== this.sequence) return;
      if (record) this.records.set(id, record);
      this.current.set(record);
    } catch {
      // The label stays unknown; the value is kept.
    }
  }
}

/**
 * Filters a list for a search on code and both names (Arabic letter forms folded); codes that start
 * with the query come first. At most `limit` results.
 */
export function searchRecords<R extends CodedRecord>(list: readonly R[], query: string, limit = 50): R[] {
  const q = normalizeSearch(query);
  if (!q) return list.slice(0, limit);
  const starts: R[] = [];
  const contains: R[] = [];
  for (const record of list) {
    const code = normalizeSearch(record.code);
    if (code.startsWith(q)) starts.push(record);
    else if (code.includes(q) || normalizeSearch(record.nameAr).includes(q) || normalizeSearch(record.nameEn).includes(q)) contains.push(record);
  }
  return [...starts, ...contains].slice(0, limit);
}
