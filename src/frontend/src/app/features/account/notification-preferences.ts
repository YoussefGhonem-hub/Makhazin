import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import type { PreferenceDto } from '../../core/api/api-types';
import { NotificationsApi } from '../../core/api/api-workspace';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { Icon } from '../../shared/ui/icon/icon';
import { SkeletonList } from '../../shared/ui/skeleton';
import { MkSpinner } from '../../shared/ui/spinner';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { MkSwitch } from '../../shared/ui/switch';

/**
 * My account → Notifications (P4): per alert (an approval waits for me, I was mentioned…), whether
 * it shows in the app's bell and whether it is also emailed. Each switch saves at once.
 */
@Component({
  selector: 'mk-notification-preferences',
  imports: [TranslatePipe, NamePipe, MkSwitch, MkSpinner, SkeletonList, StateSwitcher, StateTemplate, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
      <ng-template mkState="loading"><mk-skeleton-list [count]="4" [columns]="0" /></ng-template>
      <ng-template mkState="empty"><p class="mk-muted">{{ 'notifyPrefs.none' | t }}</p></ng-template>
      <ng-template mkState="content">
        <table class="prefs">
          <caption class="mk-visually-hidden">{{ 'notifyPrefs.title' | t }}</caption>
          <thead>
            <tr>
              <th scope="col">{{ 'notifyPrefs.alert' | t }}</th>
              <th scope="col" class="channel">{{ 'notifyPrefs.inApp' | t }}</th>
              <th scope="col" class="channel">{{ 'notifyPrefs.email' | t }}</th>
            </tr>
          </thead>
          <tbody>
            @for (pref of prefs(); track pref.alertKey) {
              <tr>
                <th scope="row" dir="auto">{{ pref | mkName }}</th>
                <td class="channel">
                  <mk-switch [value]="pref.inApp" [disabled]="saving()" (valueChange)="toggle(pref, 'inApp', $event)" [ariaLabel]="i18n.name(pref) + ' — ' + ('notifyPrefs.inApp' | t)" />
                </td>
                <td class="channel">
                  <mk-switch [value]="pref.email" [disabled]="saving()" (valueChange)="toggle(pref, 'email', $event)" [ariaLabel]="i18n.name(pref) + ' — ' + ('notifyPrefs.email' | t)" />
                </td>
              </tr>
            }
          </tbody>
        </table>
        <p class="status" aria-live="polite">
          @if (saving()) {
            <mk-spinner [size]="14" />{{ 'notifyPrefs.saving' | t }}
          } @else if (savedOnce()) {
            <mk-icon name="check" [size]="14" />{{ 'notifyPrefs.saved' | t }}
          }
        </p>
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .prefs { inline-size: 100%; border-collapse: collapse; font: var(--mk-body); }
    .prefs th, .prefs td { padding: 10px 8px; border-block-end: 1px solid var(--mk-outline-variant); text-align: start; }
    .prefs thead th { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .prefs tbody th { font-weight: 500; }
    .channel { inline-size: 110px; text-align: center !important; }
    .status { display: flex; align-items: center; gap: 6px; min-block-size: 20px; margin: 8px 0 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class NotificationPreferences implements OnInit {
  private readonly api = inject(NotificationsApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  protected readonly i18n = inject(I18n);

  protected readonly prefs = signal<PreferenceDto[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly savedOnce = signal(false);
  protected readonly state = computed<ViewState>(() => (this.error() ? 'error' : !this.loaded() ? 'loading' : this.prefs().length ? 'content' : 'empty'));

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      this.prefs.set(await this.api.preferences());
      this.loaded.set(true);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected async toggle(pref: PreferenceDto, channel: 'inApp' | 'email', on: boolean): Promise<void> {
    const before = this.prefs();
    const next = before.map((p) => (p.alertKey === pref.alertKey ? { ...p, [channel]: on } : p));
    this.prefs.set(next);
    this.saving.set(true);
    try {
      await this.api.savePreferences(next.map((p) => ({ alertKey: p.alertKey, inApp: p.inApp, email: p.email })));
      this.savedOnce.set(true);
    } catch (failure) {
      this.prefs.set(before);
      this.notify.error(failure);
    } finally {
      this.saving.set(false);
    }
  }
}
