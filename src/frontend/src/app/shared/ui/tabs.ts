import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, model } from '@angular/core';
import { ThemeService } from '../../core/theme/theme.service';
import { uniqueId } from './ids';

/**
 * Tabs (WAI-ARIA APG tabs, automatic activation): one tab stop; Left / Right move and select
 * (mirrored in Arabic), Home / End go to the first / last tab. Only the chosen panel is rendered.
 *
 * ```html
 * <mk-tabs [(value)]="tab">
 *   <mk-tab-list [ariaLabel]="'account.title' | t">
 *     <mk-tab value="profile">Profile</mk-tab>
 *     <mk-tab value="security">Security</mk-tab>
 *   </mk-tab-list>
 *   <mk-tab-panel value="profile">…</mk-tab-panel>
 *   <mk-tab-panel value="security">…</mk-tab-panel>
 * </mk-tabs>
 * ```
 */
@Component({
  selector: 'mk-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-tabs' },
  template: `<ng-content />`,
  styles: `:host { display: block; min-inline-size: 0; }`,
})
export class MkTabs {
  readonly value = model<string>('');
  readonly id = uniqueId('mk-tabs');

  tabId(value: string): string {
    return `${this.id}-tab-${value}`;
  }

  panelId(value: string): string {
    return `${this.id}-panel-${value}`;
  }
}

@Component({
  selector: 'mk-tab-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-tab-list', role: 'tablist', '[attr.aria-label]': 'ariaLabel()', '(keydown)': 'onKeydown($event)' },
  template: `<ng-content />`,
  styles: `
    :host {
      display: flex;
      gap: 4px;
      overflow-x: auto;
      scrollbar-width: none;
      border-block-end: 1px solid var(--mk-outline-variant);
    }
  `,
})
export class MkTabList {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly theme = inject(ThemeService);
  readonly ariaLabel = input<string | null>(null);

  protected onKeydown(event: KeyboardEvent): void {
    const tabs = [...this.host.querySelectorAll<HTMLElement>('[role="tab"]:not([aria-disabled="true"])')];
    const current = tabs.indexOf(document.activeElement as HTMLElement);
    if (current < 0) return;
    const next = this.theme.rtl() ? 'ArrowLeft' : 'ArrowRight';
    const previous = next === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    let target: number;
    if (event.key === next) target = (current + 1) % tabs.length;
    else if (event.key === previous) target = (current - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = tabs.length - 1;
    else return;
    event.preventDefault();
    tabs[target].focus();
    tabs[target].click();
  }
}

@Component({
  selector: 'mk-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'mk-tab',
    role: 'tab',
    '[id]': 'tabs.tabId(value())',
    '[attr.aria-selected]': 'selected()',
    '[attr.aria-controls]': 'controls() ?? tabs.panelId(value())',
    '[attr.aria-disabled]': 'disabled() || null',
    '[tabIndex]': 'selected() ? 0 : -1',
    '(click)': 'select()',
    '(keydown.enter)': 'select()',
    '(keydown.space)': 'select(); $event.preventDefault()',
  },
  template: `<ng-content />`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex: none;
      min-block-size: 48px;
      padding-inline: 16px;
      margin-block-end: -1px;
      border-block-end: 2px solid transparent;
      color: var(--mk-on-surface-variant);
      font: var(--mk-title-s);
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
      outline: none;
      transition: color var(--mk-fast) var(--mk-ease-enter), border-color var(--mk-normal) var(--mk-ease-standard);
    }
    :host(:hover) { color: var(--mk-on-surface); }
    :host([aria-selected='true']) { color: var(--mk-primary); border-block-end-color: var(--mk-primary); }
    :host(:focus-visible) { outline: 2px solid var(--mk-primary); outline-offset: -4px; border-radius: 6px; }
    :host([aria-disabled='true']) { opacity: 0.45; cursor: default; }
    :host-context([data-density='desktop']) { min-block-size: 40px; padding-inline: 12px; }
  `,
})
export class MkTab {
  protected readonly tabs = inject(MkTabs);
  readonly value = input.required<string>();
  readonly disabled = input(false);
  /** The id of the region this tab shows, when it is not an <mk-tab-panel>. */
  readonly controls = input<string | null>(null);
  protected readonly selected = computed(() => this.tabs.value() === this.value());

  protected select(): void {
    if (!this.disabled()) this.tabs.value.set(this.value());
  }
}

@Component({
  selector: 'mk-tab-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'mk-tab-panel',
    role: 'tabpanel',
    '[id]': 'tabs.panelId(value())',
    '[attr.aria-labelledby]': 'tabs.tabId(value())',
    '[hidden]': '!selected()',
    '[attr.tabindex]': 'selected() ? 0 : null',
  },
  template: `
    @if (selected()) {
      <ng-content />
    }
  `,
  styles: `:host { display: block; padding-block-start: 16px; outline: none; } :host([hidden]) { display: none; }`,
})
export class MkTabPanel {
  protected readonly tabs = inject(MkTabs);
  readonly value = input.required<string>();
  protected readonly selected = computed(() => this.tabs.value() === this.value());
}

export const MK_TABS = [MkTabs, MkTabList, MkTab, MkTabPanel] as const;
