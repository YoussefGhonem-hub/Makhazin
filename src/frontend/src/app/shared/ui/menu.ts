import { CdkContextMenuTrigger, CdkMenu, CdkMenuItem, CdkMenuItemCheckbox, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, Directive, booleanAttribute, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MkIconButton } from './button';
import { Icon } from './icon/icon';
import type { IconName } from './icon/icons.generated';
import { BELOW_END, BELOW_START } from './popover';

/** One entry of a data-driven menu. */
export interface MenuItem {
  label?: string;
  icon?: IconName;
  /** Red, for destructive actions. */
  danger?: boolean;
  disabled?: boolean;
  /** A line between groups (no label). */
  separator?: boolean;
  /** A small heading above a group (no action). */
  heading?: boolean;
  /** A checkable entry (`menuitemcheckbox`); true / false sets its state. */
  checked?: boolean;
  routerLink?: string | readonly unknown[];
  command?: () => void;
}

/**
 * The menu panel (WAI-ARIA APG menu, behaviour from the CDK menu: arrow keys, Home / End,
 * type-ahead, Escape closes and returns focus to the trigger; mirrored in Arabic).
 *
 * ```html
 * <button mkButton [mkMenuTriggerFor]="more">More</button>
 * <ng-template #more>
 *   <div mkMenu>
 *     <button mkMenuItem (triggered)="edit()"><mk-icon name="pencil" />Edit</button>
 *   </div>
 * </ng-template>
 * ```
 */
@Directive({
  selector: '[mkMenu]',
  hostDirectives: [CdkMenu],
  host: { class: 'mk-floating mk-menu' },
})
export class MkMenu {}

@Directive({
  selector: '[mkMenuItem]',
  hostDirectives: [
    { directive: CdkMenuItem, inputs: ['cdkMenuItemDisabled: disabled'], outputs: ['cdkMenuItemTriggered: triggered'] },
  ],
  // A disabled menu item stays focusable (APG; CdkMenuItem sets aria-disabled), so the native
  // `disabled` attribute, which `<button mkMenuItem disabled>` would leave on the button, is removed.
  host: { class: 'mk-menu__item', '[class.is-danger]': 'danger()', '[attr.disabled]': 'null' },
})
export class MkMenuItem {
  readonly danger = input(false, { transform: booleanAttribute });
}

/** Opens a menu template from a button: `[mkMenuTriggerFor]="tpl"`, aligned to the button's start. */
@Directive({
  selector: '[mkMenuTriggerFor]',
  hostDirectives: [
    {
      directive: CdkMenuTrigger,
      inputs: ['cdkMenuTriggerFor: mkMenuTriggerFor', 'cdkMenuPosition: mkMenuPosition', 'cdkMenuTriggerData: mkMenuTriggerData'],
      outputs: ['cdkMenuOpened: menuOpened', 'cdkMenuClosed: menuClosed'],
    },
  ],
})
export class MkMenuTrigger {}

/** Opens a menu template at the pointer on right-click / long-press (and with the context menu key). */
@Directive({
  selector: '[mkContextMenuTriggerFor]',
  hostDirectives: [
    {
      directive: CdkContextMenuTrigger,
      inputs: ['cdkContextMenuTriggerFor: mkContextMenuTriggerFor', 'cdkContextMenuTriggerData: mkContextMenuTriggerData', 'cdkContextMenuDisabled: mkContextMenuDisabled'],
    },
  ],
})
export class MkContextMenuTrigger {}

/** A menu built from a list of {@link MenuItem}s. */
@Component({
  selector: 'mk-menu-list',
  imports: [CdkMenuItem, CdkMenuItemCheckbox, RouterLink, Icon],
  hostDirectives: [CdkMenu],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-floating mk-menu' },
  template: `
    @for (item of items(); track $index) {
      @if (item.separator) {
        <div class="mk-menu__separator" role="separator"></div>
      } @else if (item.heading) {
        <div class="mk-menu__heading" role="presentation">{{ item.label }}</div>
      } @else if (item.checked !== undefined) {
        <button type="button" class="mk-menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="item.checked" [cdkMenuItemDisabled]="!!item.disabled" (cdkMenuItemTriggered)="item.command?.()">
          <mk-icon [name]="item.checked ? 'check' : (item.icon ?? 'circle')" [style.visibility]="item.checked || item.icon ? 'visible' : 'hidden'" />
          {{ item.label }}
        </button>
      } @else if (item.routerLink) {
        <a class="mk-menu__item" cdkMenuItem [class.is-danger]="item.danger" [routerLink]="item.routerLink" [cdkMenuItemDisabled]="!!item.disabled">
          @if (item.icon) {
            <mk-icon [name]="item.icon" />
          }
          {{ item.label }}
        </a>
      } @else {
        <button type="button" class="mk-menu__item" cdkMenuItem [class.is-danger]="item.danger" [cdkMenuItemDisabled]="!!item.disabled" (cdkMenuItemTriggered)="item.command?.()">
          @if (item.icon) {
            <mk-icon [name]="item.icon" />
          }
          {{ item.label }}
        </button>
      }
    }
  `,
})
export class MkMenuList {
  readonly items = input.required<readonly MenuItem[]>();
}

/**
 * An icon button (default: the vertical ellipsis) or a text button that opens a list of items.
 *
 * ```html
 * <mk-menu-button [items]="rowActions" [label]="'common.more' | t" />
 * ```
 */
@Component({
  selector: 'mk-menu-button',
  imports: [MkIconButton, MkMenuTrigger, MkMenuList, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (text()) {
      <button type="button" class="mk-btn mk-btn--{{ variant() }}" [class.mk-btn--sm]="size() === 'sm'" [mkMenuTriggerFor]="menu" [mkMenuPosition]="positions()" [disabled]="disabled()">
        @if (icon()) {
          <mk-icon [name]="icon()!" />
        }
        {{ text() }}
        <mk-icon name="chevron-down" [size]="16" />
      </button>
    } @else {
      <button type="button" mkIconButton [label]="label()" [mkMenuTriggerFor]="menu" [mkMenuPosition]="positions()" [disabled]="disabled()">
        <mk-icon [name]="icon() ?? 'ellipsis-v'" />
      </button>
    }
    <ng-template #menu><mk-menu-list [items]="items()" /></ng-template>
  `,
  styles: `:host { display: inline-flex; }`,
})
export class MkMenuButton {
  readonly items = input.required<readonly MenuItem[]>();
  /** The accessible name of the icon button (also its tooltip). */
  readonly label = input('');
  /** Shows a text button with this caption instead of an icon button. */
  readonly text = input<string | null>(null);
  readonly icon = input<IconName | null>(null);
  readonly variant = input<'text' | 'outlined' | 'tonal' | 'filled'>('outlined');
  readonly size = input<'md' | 'sm'>('md');
  readonly align = input<'start' | 'end'>('end');
  readonly disabled = input(false, { transform: booleanAttribute });

  protected positions(): ConnectedPosition[] {
    return this.align() === 'end' ? BELOW_END : BELOW_START;
  }
}
