import { ChangeDetectionStrategy, Component, booleanAttribute, inject, input, model, output } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { Icon } from './icon/icon';
import type { IconName } from './icon/icons.generated';

/**
 * A chip (Material 3): `selectable` makes a filter chip (a toggle button, `aria-pressed`, with a
 * check when on); `removable` adds a remove button (an input chip, e.g. a chosen value or an active
 * filter); otherwise it is a plain assist chip.
 *
 * ```html
 * <mk-chip selectable [(selected)]="onlyMine">Mine</mk-chip>
 * <mk-chip removable (removed)="clear('status')">Status: Draft</mk-chip>
 * ```
 */
@Component({
  selector: 'mk-chip',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-chip', '[class.on]': 'selectable() && selected()', '[class.is-disabled]': 'disabled()' },
  template: `
    @if (selectable()) {
      <button type="button" class="main" [attr.aria-pressed]="selected()" [disabled]="disabled()" (click)="selected.set(!selected())">
        @if (selected()) {
          <mk-icon name="check" [size]="16" />
        } @else if (icon()) {
          <mk-icon [name]="icon()!" [size]="16" />
        }
        <span class="text"><ng-content /></span>
      </button>
    } @else {
      <span class="main">
        @if (icon()) {
          <mk-icon [name]="icon()!" [size]="16" />
        }
        <span class="text"><ng-content /></span>
      </span>
    }
    @if (removable()) {
      <button type="button" class="remove" [disabled]="disabled()" [attr.aria-label]="removeLabel() || i18n.t('ui.remove')" (click)="removed.emit()">
        <mk-icon name="times" [size]="14" />
      </button>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      max-inline-size: 100%;
      min-block-size: 32px;
      border: 1px solid var(--mk-outline);
      border-radius: 8px;
      background: transparent;
      color: var(--mk-on-surface-variant);
      font: var(--mk-label-l);
      vertical-align: middle;
      transition: background-color var(--mk-fast) var(--mk-ease-enter);
    }
    :host(.on) { background: var(--mk-secondary-container); border-color: transparent; color: var(--mk-on-secondary-container); }
    :host(.is-disabled) { opacity: 0.45; }
    .main {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-inline-size: 0;
      min-block-size: 30px;
      padding-inline: 12px;
      border: 0;
      border-radius: inherit;
      background: transparent;
      color: inherit;
      font: inherit;
    }
    button.main { cursor: pointer; }
    button.main:hover:not(:disabled) { background: color-mix(in srgb, currentColor 8%, transparent); }
    button:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 1px; }
    .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    :host:has(.remove) .main { padding-inline-end: 4px; }
    .remove {
      display: inline-grid;
      place-items: center;
      inline-size: 24px;
      block-size: 24px;
      margin-inline-end: 4px;
      padding: 0;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: inherit;
      cursor: pointer;
    }
    .remove:hover { background: color-mix(in srgb, currentColor 12%, transparent); }
    :host-context([data-density='desktop']) { min-block-size: 26px; border-radius: 999px; font: var(--mk-label-m); }
    :host-context([data-density='desktop']) .main { min-block-size: 24px; padding-inline: 10px; }
  `,
})
export class MkChip {
  protected readonly i18n = inject(I18n);
  readonly selectable = input(false, { transform: booleanAttribute });
  readonly selected = model(false);
  readonly removable = input(false, { transform: booleanAttribute });
  readonly removeLabel = input<string | null>(null);
  readonly icon = input<IconName | null>(null);
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly removed = output<void>();
}
