import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NumberPipe } from '../../core/i18n/pipes';
import { Icon } from './icon/icon';

/** Status colours (DESIGN §3.4): outlined chips for the document lifecycle and similar states. */
export type StatusTone = 'outline' | 'tertiary' | 'secondary' | 'primary' | 'error';

/** Document lifecycle → chip colour (ADR 0003). */
export const LIFECYCLE_TONES: Record<string, StatusTone> = {
  Draft: 'outline',
  PendingApproval: 'tertiary',
  Approved: 'secondary',
  Posted: 'primary',
  Cancelled: 'error',
  Rejected: 'error',
};

/** Outlined pill: 1px border and label-M text in the status colour, padding 10×3. */
@Component({
  selector: 'mk-status-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-tone]': 'tone()' },
  template: `<ng-content />`,
  styles: `
    :host {
      --tone: var(--mk-outline);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border: 1px solid var(--tone);
      border-radius: 999px;
      color: var(--tone);
      font: var(--mk-label-m);
      white-space: nowrap;
      line-height: 1.3;
    }
    :host([data-tone='outline']) { --tone: var(--mk-on-surface-variant); border-color: var(--mk-outline); }
    :host([data-tone='tertiary']) { --tone: var(--mk-tertiary); }
    :host([data-tone='secondary']) { --tone: var(--mk-secondary); }
    :host([data-tone='primary']) { --tone: var(--mk-primary); }
    :host([data-tone='error']) { --tone: var(--mk-error); }
  `,
})
export class StatusChip {
  readonly tone = input<StatusTone>('outline');
}

/** Meaning colours (DESIGN §3.3) as a filled badge, with a label (colour never works alone). */
export type BadgeTone = 'info' | 'success' | 'danger' | 'warning' | 'neutral' | 'attention';

@Component({
  selector: 'mk-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-tone]': 'tone()' },
  template: `<ng-content />`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      font: var(--mk-label-m);
      white-space: nowrap;
      line-height: 1.3;
      background: var(--mk-surface-container-high);
      color: var(--mk-on-surface);
    }
    :host([data-tone='info']) { background: var(--mk-info); color: var(--mk-on-info); }
    :host([data-tone='success']) { background: var(--mk-success); color: var(--mk-on-success); }
    :host([data-tone='danger']) { background: var(--mk-danger); color: var(--mk-on-danger); }
    :host([data-tone='warning']) { background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); }
    :host([data-tone='attention']) { background: var(--mk-attention); color: var(--mk-on-attention); }
  `,
})
export class Badge {
  readonly tone = input<BadgeTone>('neutral');
}

/**
 * KPI change (DESIGN §9): a 14px arrow and the percentage in bold. `primary` when the change is
 * better, `error` when worse, `on-surface-variant` when flat. "Better" depends on the metric.
 */
@Component({
  selector: 'mk-change-chip',
  imports: [Icon, NumberPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-trend]': 'trend()' },
  template: `
    @if (direction() !== 0) {
      <mk-icon [name]="direction() > 0 ? 'arrow-up' : 'arrow-down'" [size]="14" />
    }
    <bdi dir="ltr">{{ value() / 100 | mkNumber: { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' } }}</bdi>
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      font: var(--mk-label-m);
      font-weight: 700;
      color: var(--mk-on-surface-variant);
    }
    :host([data-trend='better']) { color: var(--mk-primary); }
    :host([data-trend='worse']) { color: var(--mk-error); }
  `,
})
export class ChangeChip {
  /** The change in percent (12.5 = +12.5%). */
  readonly value = input.required<number>();
  /** Whether a rise is good (sales) or bad (expenses). */
  readonly higherIsBetter = input(true);

  protected readonly direction = computed(() => Math.sign(this.value()));
  protected readonly trend = computed(() => {
    const d = this.direction();
    if (d === 0) return 'flat';
    return (d > 0) === this.higherIsBetter() ? 'better' : 'worse';
  });
}
