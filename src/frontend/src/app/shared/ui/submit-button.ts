import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, effect, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Icon } from './icon/icon';

export type SubmitStatus = 'idle' | 'loading' | 'success';

/** Matches --mk-loader-delay in design/tokens.css: faster actions show no spinner. */
const LOADER_DELAY_MS = 300;

/**
 * A filled button whose label morphs into a spinner while the action runs, then into a check
 * (DESIGN §9). It keeps its size: the faces share one grid cell and crossfade. Actions under 300 ms
 * skip the spinner. While busy it ignores clicks; screen readers hear "Loading…" then "Done".
 */
@Component({
  selector: 'mk-submit-button',
  imports: [Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      class="mk-btn"
      [class.mk-btn--filled]="variant() === 'filled'"
      [class.mk-btn--tonal]="variant() === 'tonal'"
      [class.mk-btn--danger]="variant() === 'danger'"
      [class.mk-btn--block]="block()"
      [type]="type()"
      [disabled]="disabled()"
      [attr.aria-busy]="status() === 'loading' || null"
      (click)="onClick($event)"
    >
      <span class="faces">
        <span class="face" [class.on]="face() === 'label'"><ng-content /></span>
        <span class="face" [class.on]="face() === 'spinner'" aria-hidden="true"><span class="spinner"></span></span>
        <span class="face check" [class.on]="face() === 'check'" aria-hidden="true"><mk-icon name="check" [size]="22" /></span>
      </span>
      <span class="mk-visually-hidden" aria-live="polite">
        @if (status() === 'loading') {
          {{ 'common.loading' | t }}
        } @else if (status() === 'success') {
          {{ 'common.done' | t }}
        }
      </span>
    </button>
  `,
  styles: `
    :host { display: inline-flex; }
    :host(.block), :host([block]) { display: flex; }
    button { min-inline-size: 96px; }
    .faces { display: inline-grid; place-items: center; }
    .face {
      grid-area: 1 / 1;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      opacity: 0;
      transform: scale(0.6);
      transition: opacity var(--mk-normal-exit) var(--mk-ease-exit), transform var(--mk-normal-exit) var(--mk-ease-exit);
    }
    .face.on {
      opacity: 1;
      transform: none;
      transition: opacity var(--mk-normal) var(--mk-ease-enter), transform var(--mk-slow) var(--mk-ease-spring-bouncy);
    }
    .face:first-child { transform: none; }
    .spinner {
      inline-size: 20px;
      block-size: 20px;
      border-radius: 50%;
      border: 2.5px solid currentColor;
      border-inline-end-color: transparent;
      animation: mk-spin calc(var(--mk-slow) * 2) linear infinite;
    }
    @keyframes mk-spin { to { transform: rotate(1turn); } }
    @media (prefers-reduced-motion: reduce) {
      .face, .face.on { transform: none; }
    }
  `,
})
export class SubmitButton {
  readonly status = input<SubmitStatus>('idle');
  readonly type = input<'submit' | 'button'>('submit');
  readonly variant = input<'filled' | 'tonal' | 'danger'>('filled');
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly block = input(false, { transform: booleanAttribute });
  readonly pressed = output<MouseEvent>();

  protected readonly face = signal<'label' | 'spinner' | 'check'>('label');

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
    effect(() => {
      const status = this.status();
      clearTimeout(timer);
      if (status === 'loading') {
        this.face.set('label');
        timer = setTimeout(() => this.face.set('spinner'), LOADER_DELAY_MS);
      } else {
        this.face.set(status === 'success' ? 'check' : 'label');
      }
    });
  }

  protected onClick(event: MouseEvent): void {
    if (this.status() !== 'idle') {
      event.preventDefault();
      return;
    }
    this.pressed.emit(event);
  }
}
