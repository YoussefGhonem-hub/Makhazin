import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { ThemeMode } from '../core/api/api-types';
import { I18n } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/pipes';
import { BranchContext } from '../core/session/branch-context.service';
import { PreferencesSync } from '../core/session/preferences-sync.service';
import { PreferencesService } from '../core/theme/preferences.service';
import { MkIconButton } from '../shared/ui/button';
import { Icon } from '../shared/ui/icon/icon';
import type { IconName } from '../shared/ui/icon/icons.generated';
import { MenuItem, MkMenuList, MkMenuTrigger } from '../shared/ui/menu';
import type { SelectOption } from '../shared/ui/options';
import { BELOW_END } from '../shared/ui/popover';
import { MkSelect } from '../shared/ui/select';

/**
 * The trailing controls of the page header and top bars: the branch picker (only with more than one
 * branch), the language switch and the theme menu. Changes apply at once and are saved on the
 * profile when signed in.
 */
@Component({
  selector: 'mk-quick-settings',
  imports: [TranslatePipe, Icon, MkIconButton, MkSelect, MkMenuTrigger, MkMenuList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.on-brand]': 'onBrand()' },
  template: `
    @if (showBranch() && branches.canPick()) {
      <mk-select
        class="branch"
        [options]="branchOptions()"
        [value]="branches.branch()?.id ?? null"
        (valueChange)="$event && branches.select($any($event))"
        [ariaLabel]="'shell.branch' | t"
      />
    }
    <button type="button" mkIconButton class="lang" [label]="'shell.switchLanguage' | t" (click)="toggleLanguage()">
      <span class="lang-code" aria-hidden="true">{{ 'shell.otherLanguageShort' | t }}</span>
    </button>
    <button type="button" mkIconButton [label]="'shell.theme' | t" [mkMenuTriggerFor]="themeMenu" [mkMenuPosition]="menuPosition">
      <mk-icon [name]="themeIcon()" />
    </button>
    <ng-template #themeMenu><mk-menu-list [items]="themeItems()" /></ng-template>
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 4px; }
    :host(.on-brand) .mk-icon-btn { color: var(--mk-on-pine); }
    .lang-code { font: var(--mk-label-l); font-weight: 700; line-height: 1; }
    .branch { min-inline-size: 180px; max-inline-size: 260px; margin-inline-end: 6px; }
  `,
})
export class QuickSettings {
  protected readonly prefs = inject(PreferencesService);
  protected readonly branches = inject(BranchContext);
  private readonly sync = inject(PreferencesSync);
  private readonly i18n = inject(I18n);

  readonly showBranch = input(false);
  readonly onBrand = input(false);

  protected readonly themeIcon = computed<IconName>(() => {
    const mode = this.prefs.themeMode();
    return mode === 'Dark' ? 'moon' : mode === 'Light' ? 'sun' : 'desktop';
  });

  protected readonly menuPosition = BELOW_END;

  protected readonly branchOptions = computed<SelectOption<string>[]>(() =>
    this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })),
  );

  protected readonly themeItems = computed<MenuItem[]>(() => {
    const current = this.prefs.themeMode();
    const item = (mode: ThemeMode, key: string, icon: IconName): MenuItem => ({
      label: this.i18n.t(key),
      icon,
      checked: current === mode,
      command: () => void this.sync.setTheme(mode),
    });
    return [item('System', 'prefs.themeSystem', 'desktop'), item('Light', 'prefs.themeLight', 'sun'), item('Dark', 'prefs.themeDark', 'moon')];
  });

  protected toggleLanguage(): void {
    void this.sync.setLocale(this.prefs.locale() === 'ar' ? 'en' : 'ar');
  }
}
