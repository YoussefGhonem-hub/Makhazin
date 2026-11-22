import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, Injectable, inject, signal } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Icon } from './icon/icon';
import type { IconName } from './icon/icons.generated';

export type ToastTone = 'success' | 'info' | 'error';

export interface ToastOptions {
  tone?: ToastTone;
  /** Milliseconds on screen (paused while hovered or focused). 0 keeps it until closed. */
  life?: number;
  /** One action button, e.g. Undo. */
  action?: { label: string; run: () => void };
}

export interface Toast extends Required<Omit<ToastOptions, 'action'>> {
  id: number;
  message: string;
  action?: ToastOptions['action'];
  leaving: boolean;
}

const ICONS: Record<ToastTone, IconName> = { success: 'check-circle', info: 'info-circle', error: 'exclamation-circle' };
const MAX_VISIBLE = 3;

/**
 * Snackbars (DESIGN §5): short confirmations and failures at the bottom of the screen, above the
 * phone's bottom bar. Screen readers hear them through the CDK LiveAnnouncer (errors assertively).
 */
@Injectable({ providedIn: 'root' })
export class Toaster {
  private readonly announcer = inject(LiveAnnouncer);
  private readonly list = signal<Toast[]>([]);
  private readonly timers = new Map<number, { timer?: ReturnType<typeof setTimeout>; left: number; started: number }>();
  private nextId = 0;

  readonly toasts = this.list.asReadonly();

  show(message: string, options: ToastOptions = {}): number {
    const tone = options.tone ?? 'info';
    const toast: Toast = { id: ++this.nextId, message, tone, life: options.life ?? (tone === 'error' ? 6000 : 3500), action: options.action, leaving: false };
    const list = [...this.list(), toast];
    for (const old of list.slice(0, Math.max(0, list.length - MAX_VISIBLE))) this.dismiss(old.id);
    this.list.update((current) => [...current, toast]);
    void this.announcer.announce(message, tone === 'error' ? 'assertive' : 'polite');
    if (toast.life > 0) {
      this.timers.set(toast.id, { left: toast.life, started: Date.now() });
      this.resume(toast.id);
    }
    return toast.id;
  }

  dismiss(id: number): void {
    const entry = this.timers.get(id);
    clearTimeout(entry?.timer);
    this.timers.delete(id);
    this.list.update((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    // Removed once its exit animation (--mk-fast-exit) is over.
    setTimeout(() => this.list.update((list) => list.filter((t) => t.id !== id)), 120);
  }

  pause(id: number): void {
    const entry = this.timers.get(id);
    if (!entry?.timer) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.left -= Date.now() - entry.started;
  }

  resume(id: number): void {
    const entry = this.timers.get(id);
    if (!entry || entry.timer) return;
    entry.started = Date.now();
    entry.timer = setTimeout(() => this.dismiss(id), Math.max(entry.left, 1000));
  }

  clear(): void {
    for (const toast of this.list()) this.dismiss(toast.id);
  }
}

/** Where the snackbars show; placed once in the app root. */
@Component({
  selector: 'mk-toast-host',
  imports: [Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-toast-host' },
  template: `
    @for (toast of toaster.toasts(); track toast.id) {
      <div
        class="toast"
        [class.leaving]="toast.leaving"
        [attr.data-tone]="toast.tone"
        (mouseenter)="toaster.pause(toast.id)"
        (mouseleave)="toaster.resume(toast.id)"
        (focusin)="toaster.pause(toast.id)"
        (focusout)="toaster.resume(toast.id)"
      >
        <mk-icon class="icon" [name]="icons[toast.tone]" [size]="20" />
        <span class="text">{{ toast.message }}</span>
        @if (toast.action; as action) {
          <button type="button" class="action" (click)="action.run(); toaster.dismiss(toast.id)">{{ action.label }}</button>
        }
        <button type="button" class="close" [attr.aria-label]="'common.close' | t" (click)="toaster.dismiss(toast.id)">
          <mk-icon name="times" [size]="18" />
        </button>
      </div>
    }
  `,
  styles: `
    :host {
      position: fixed;
      inset-inline: 16px;
      inset-block-end: 16px;
      z-index: 1100;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      pointer-events: none;
    }
    @media (max-width: 599px) {
      /* Above the bottom bar and its raised disc. */
      :host { inset-block-end: calc(64px + 22px + env(safe-area-inset-bottom, 0px)); }
    }
    .toast {
      display: flex;
      align-items: center;
      gap: 10px;
      inline-size: min(100%, 560px);
      min-block-size: 48px;
      padding: 6px 6px 6px 16px;
      padding-inline: 16px 6px;
      border-radius: var(--mk-snackbar-radius);
      background: var(--mk-inverse-surface);
      color: var(--mk-on-inverse-surface);
      box-shadow: 0 8px 24px color-mix(in srgb, var(--mk-shadow) 18%, transparent);
      font: var(--mk-body-m);
      font-weight: 500;
      pointer-events: auto;
      animation: mk-enter var(--mk-normal) var(--mk-ease-enter) both;
    }
    .toast.leaving { animation: mk-fade-out var(--mk-fast-exit) var(--mk-ease-exit) both; }
    .icon { color: var(--mk-inverse-primary); }
    .toast[data-tone='error'] .icon { color: var(--mk-attention); }
    .text { flex: 1 1 auto; min-inline-size: 0; overflow-wrap: anywhere; padding-block: 8px; }
    .action, .close {
      flex: none;
      border: 0;
      background: transparent;
      color: var(--mk-inverse-primary);
      font: var(--mk-button-text);
      cursor: pointer;
      border-radius: 999px;
    }
    .action { min-block-size: 36px; padding-inline: 12px; }
    .close { display: inline-grid; place-items: center; inline-size: 36px; block-size: 36px; color: var(--mk-on-inverse-surface); }
    .action:hover, .close:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
    .action:focus-visible, .close:focus-visible { outline: 2px solid var(--mk-inverse-primary); outline-offset: 0; }
    :host-context([data-density='desktop']) .action, :host-context([data-density='desktop']) .close { border-radius: 4px; }
    @media (prefers-reduced-motion: reduce) { .toast { animation: mk-fade-in var(--mk-fast) var(--mk-ease-enter) both; } }
  `,
})
export class ToastHost {
  protected readonly toaster = inject(Toaster);
  protected readonly icons = ICONS;
}
