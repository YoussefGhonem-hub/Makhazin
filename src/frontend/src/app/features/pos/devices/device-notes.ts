import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { MkButton } from '../../../shared/ui/button';
import { Icon } from '../../../shared/ui/icon/icon';
import { POS_MODULE, POS_TILL } from '../pos.access';

/**
 * How a device joins a terminal: on the till itself, in the browser that becomes the device (`POST /api/pos/terminals/{id}/devices` comes
 * from that browser, which keeps the device key it is given once). The back office never registers one.
 */
@Component({
  selector: 'mk-pos-register-note',
  imports: [RouterLink, TranslatePipe, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="note">
      <mk-icon name="tablet-smartphone" [size]="22" />
      <div class="text">
        <strong>{{ 'pos.devices.registerTitle' | t }}</strong>
        <p>{{ 'pos.devices.registerHint' | t: { code: terminalCode() } }}</p>
      </div>
      @if (canTill) {
        <a mkButton="tonal" size="sm" routerLink="/pos/till"><mk-icon name="scan-barcode" />{{ 'pos.devices.openTill' | t }}</a>
      }
    </div>
  `,
  styles: `
    .note { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 14px; border-radius: var(--mk-field-radius); background: var(--mk-surface-container-high); }
    .note > mk-icon { color: var(--mk-primary); }
    .text { flex: 1 1 260px; display: grid; gap: 2px; min-inline-size: 0; }
    strong { font: var(--mk-title-s); }
    p { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class RegisterNote {
  readonly terminalCode = input('');
  protected readonly canTill = inject(SessionService).can(POS_TILL, POS_MODULE);
}

/**
 * Why there is no "reset": a device's number series, ETA POS serial and receipt chain are its own and never reused (ADR 0015 §3, §14.8), so
 * a replaced or reinstalled till is a new device — block this one (what it made still syncs), then register the new browser from the till.
 */
@Component({
  selector: 'mk-pos-replace-note',
  imports: [RouterLink, TranslatePipe, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="replace" aria-labelledby="pos-replace-title">
      <h2 id="pos-replace-title"><mk-icon name="rotate-ccw" [size]="18" />{{ 'pos.devices.replaceTitle' | t }}</h2>
      <p class="hint">{{ 'pos.devices.replaceHint' | t }}</p>
      <ol>
        <li>{{ 'pos.devices.replaceStep1' | t }}</li>
        <li>{{ 'pos.devices.replaceStep2' | t }}</li>
        <li>{{ 'pos.devices.replaceStep3' | t }}</li>
      </ol>
      <div class="actions">
        @if (canRevoke()) {
          <button type="button" mkButton="outlined" size="sm" (click)="revoke.emit()"><mk-icon name="ban" />{{ 'pos.devices.revoke' | t }}</button>
        }
        @if (canTill) {
          <a mkButton="text" size="sm" routerLink="/pos/till"><mk-icon name="scan-barcode" />{{ 'pos.devices.openTill' | t }}</a>
        }
      </div>
    </section>
  `,
  styles: `
    .replace { display: grid; gap: 10px; }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); font-weight: 600; }
    h2 mk-icon { color: var(--mk-primary); }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    ol { margin: 0; padding-inline-start: 22px; display: grid; gap: 4px; font: var(--mk-body-m); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  `,
})
export class ReplaceNote {
  readonly canRevoke = input(false);
  protected readonly canTill = inject(SessionService).can(POS_TILL, POS_MODULE);
  readonly revoke = output<void>();
}
