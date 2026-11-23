import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, forwardRef, inject, input, model, signal } from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { toDigits, toWesternDigits } from '../../core/i18n/format';
import { TranslatePipe } from '../../core/i18n/pipes';
import { PreferencesService } from '../../core/theme/preferences.service';
import { uniqueId } from './ids';
import { ValueControl } from './control';
import { Icon } from './icon/icon';

/**
 * A number or amount input (WAI-ARIA APG spinbutton: Up / Down step, Page Up / Page Down step ten
 * times, Home / End go to min / max). It shows the user's digits (Western or Arabic-Indic, SPEC §14)
 * and reads either, accepts `.` `,` and `٫` as the decimal point, keeps numbers left to right in
 * Arabic text, and on leaving clamps to min / max and rounds to `fractionDigits`.
 *
 * ```html
 * <mk-number-input inputId="price" formControlName="price" [min]="0" [fractionDigits]="2" suffix="EGP" />
 * ```
 */
@Component({
  selector: 'mk-number-input',
  imports: [Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MkNumberInput), multi: true }],
  host: { class: 'mk-number-input' },
  template: `
    <div class="mk-field-box" [class.is-disabled]="isDisabled()" [class.is-invalid]="invalid()">
      @if (prefix()) {
        <span class="affix" aria-hidden="true">{{ prefix() }}</span>
      }
      <input
        class="mk-field-box__input"
        type="text"
        role="spinbutton"
        dir="ltr"
        autocomplete="off"
        [attr.inputmode]="fractionDigits() > 0 ? 'decimal' : 'numeric'"
        [id]="inputId()"
        [value]="text()"
        [placeholder]="placeholder()"
        [disabled]="isDisabled()"
        [readOnly]="readonly()"
        [attr.aria-valuenow]="value()"
        [attr.aria-valuemin]="min()"
        [attr.aria-valuemax]="max()"
        [attr.aria-valuetext]="text() || null"
        [attr.aria-label]="ariaLabel()"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-invalid]="invalid() || null"
        (input)="onInput($event)"
        (focus)="focused.set(true)"
        (blur)="onBlur()"
        (keydown)="onKeydown($event)"
      />
      @if (suffix()) {
        <span class="affix" aria-hidden="true">{{ suffix() }}</span>
      }
      @if (showButtons() && !readonly()) {
        <span class="steppers">
          <button type="button" class="mk-field-box__action" tabindex="-1" [attr.aria-label]="'ui.decrease' | t" [disabled]="isDisabled() || atMin()" (click)="stepBy(-1)">
            <mk-icon name="minus" [size]="16" />
          </button>
          <button type="button" class="mk-field-box__action" tabindex="-1" [attr.aria-label]="'ui.increase' | t" [disabled]="isDisabled() || atMax()" (click)="stepBy(1)">
            <mk-icon name="plus" [size]="16" />
          </button>
        </span>
      }
    </div>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    input { text-align: end; font-variant-numeric: tabular-nums; }
    :host-context([dir='rtl']) input { text-align: start; }
    .affix { padding-inline: 12px 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); white-space: nowrap; }
    .affix:last-of-type { padding-inline: 0 12px; }
    .steppers { display: inline-flex; flex: none; }
    .steppers .mk-field-box__action { margin-inline-end: 2px; }
    .steppers .mk-field-box__action:disabled { opacity: 0.4; cursor: default; }
  `,
})
export class MkNumberInput extends ValueControl<number | null> {
  private readonly prefs = inject(PreferencesService);

  readonly value = model<number | null>(null);
  readonly inputId = input(uniqueId('mk-number'));
  readonly min = input<number | null>(null);
  readonly max = input<number | null>(null);
  readonly step = input(1);
  /** Most digits after the point (0 = whole numbers). */
  readonly fractionDigits = input(0);
  /** Always show this many digits after the point (e.g. 2 for amounts). */
  readonly minFractionDigits = input(0);
  readonly useGrouping = input(true, { transform: booleanAttribute });
  readonly showButtons = input(false, { transform: booleanAttribute });
  readonly readonly = input(false, { transform: booleanAttribute });
  readonly prefix = input<string | null>(null);
  readonly suffix = input<string | null>(null);
  readonly placeholder = input('');
  readonly ariaLabel = input<string | null>(null);

  protected readonly focused = signal(false);
  /** What the box shows; while typing it is the user's own text. */
  protected readonly text = signal('');

  protected readonly atMin = computed(() => this.min() !== null && this.value() !== null && this.value()! <= this.min()!);
  protected readonly atMax = computed(() => this.max() !== null && this.value() !== null && this.value()! >= this.max()!);

  constructor() {
    super();
    // Re-format when the value is set from outside, or the digits / precision change.
    effect(() => {
      const value = this.value();
      this.prefs.digitStyle();
      if (!this.focused()) this.text.set(this.format(value, this.useGrouping()));
    });
  }

  protected onInput(event: Event): void {
    const raw = (event.target as HTMLInputElement).value;
    this.text.set(raw);
    const parsed = this.parse(raw);
    if (parsed === undefined) return;
    this.commit(parsed);
  }

  protected onBlur(): void {
    this.focused.set(false);
    const parsed = this.parse(this.text());
    const value = parsed === undefined ? this.value() : this.clamp(parsed);
    if (value !== this.value()) this.commit(value);
    this.text.set(this.format(value, this.useGrouping()));
    this.touch();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (this.readonly()) return;
    switch (event.key) {
      case 'ArrowUp':
        this.stepBy(1);
        break;
      case 'ArrowDown':
        this.stepBy(-1);
        break;
      case 'PageUp':
        this.stepBy(10);
        break;
      case 'PageDown':
        this.stepBy(-10);
        break;
      case 'Home':
        if (this.min() === null) return;
        this.set(this.min());
        break;
      case 'End':
        if (this.max() === null) return;
        this.set(this.max());
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  protected stepBy(times: number): void {
    if (this.isDisabled()) return;
    const start = this.value() ?? this.min() ?? 0;
    this.set(this.clamp(this.round(start + times * this.step())));
  }

  private set(value: number | null): void {
    this.commit(value);
    this.text.set(this.format(value, !this.focused() && this.useGrouping()));
  }

  /** The number in `text`, `null` when empty, or `undefined` while it is not a number yet ("1." or "-"). */
  parse(text: string): number | null | undefined {
    const cleaned = toWesternDigits(text)
      .replace(/[\s٬‎‏]/g, '')
      .replace(/[٫]/g, '.')
      .replace(/,(?=\d{3}(\D|$))/g, '')
      .replace(/,/g, '.');
    if (cleaned === '') return null;
    if (!/^-?\d*\.?\d*$/.test(cleaned) || cleaned === '-' || cleaned === '.' || cleaned === '-.') return undefined;
    const number = Number(cleaned);
    if (!Number.isFinite(number)) return undefined;
    return this.round(number);
  }

  private round(value: number): number {
    const factor = 10 ** this.fractionDigits();
    return Math.round(value * factor) / factor;
  }

  private clamp(value: number | null): number | null {
    if (value === null) return null;
    const min = this.min();
    const max = this.max();
    if (min !== null && value < min) return min;
    if (max !== null && value > max) return max;
    return value;
  }

  private format(value: number | null, grouping: boolean): string {
    if (value === null || value === undefined || Number.isNaN(value)) return '';
    const text = new Intl.NumberFormat('en-US', {
      useGrouping: grouping,
      minimumFractionDigits: Math.min(this.minFractionDigits(), this.fractionDigits()),
      maximumFractionDigits: this.fractionDigits(),
    }).format(value);
    return toDigits(text, this.prefs.digitStyle());
  }

  protected override normalize(value: number | null): number | null {
    if (value === undefined || value === null || (value as unknown) === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
}
