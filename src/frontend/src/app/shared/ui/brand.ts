import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { ThemeService } from '../../core/theme/theme.service';

/**
 * Makhazin's text wordmark, until the mark exists (DESIGN §12, PHASES D15): «مخازن» in Arabic,
 * "Makhazin" in English, with one accent shape in `brand-accent`. `sweep` writes it on once with
 * a light band (the whole line is masked, so Arabic letters stay joined). `mark` shows only the
 * first letter, for discs (bottom bar, side menu, top bar on menu roots).
 */
@Component({
  selector: 'mk-wordmark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.sweep]': 'sweep()', '[class.mark]': 'mark()', '[class.rtl]': 'rtl()', role: 'img', '[attr.aria-label]': 'name()' },
  template: `<span class="text" aria-hidden="true">{{ mark() ? initial() : name() }}</span><span class="accent" aria-hidden="true"></span>`,
  styles: `
    :host {
      display: inline-flex;
      align-items: baseline;
      gap: 0.12em;
      font-family: 'Alexandria', var(--mk-font);
      font-weight: 700;
      line-height: 1;
      color: var(--mk-wordmark-color, var(--mk-primary));
      white-space: nowrap;
    }
    .accent {
      inline-size: 0.26em;
      block-size: 0.26em;
      border-radius: 0.07em;
      background: var(--mk-wordmark-accent, var(--mk-brand-accent));
      transform: rotate(45deg);
      animation: mk-pop var(--mk-slow) var(--mk-ease-spring-bouncy) both;
      animation-delay: var(--mk-normal);
    }
    :host(.sweep) .text {
      mask-image: linear-gradient(90deg, #000 40%, transparent 60%);
      mask-size: 260% 100%;
      mask-position: 100% 0;
      animation: mk-sweep calc(var(--mk-slow) * 2.75) var(--mk-ease-standard) both;
    }
    /* Arabic writes from the right: the light band sweeps right to left. */
    :host(.sweep.rtl) .text {
      mask-image: linear-gradient(270deg, #000 40%, transparent 60%);
      mask-position: 100% 0;
      animation-name: mk-sweep-rtl;
    }
    @keyframes mk-sweep {
      from { mask-position: 100% 0; }
      to { mask-position: 0 0; }
    }
    @keyframes mk-sweep-rtl {
      from { mask-position: 0 0; }
      to { mask-position: 100% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      :host(.sweep) .text { animation: none; mask-image: none; }
      .accent { animation: none; }
    }
  `,
})
export class Wordmark {
  private readonly i18n = inject(I18n);
  protected readonly rtl = inject(ThemeService).rtl;
  readonly sweep = input(false, { transform: booleanAttribute });
  readonly mark = input(false, { transform: booleanAttribute });

  protected readonly name = computed(() => this.i18n.t('app.name'));
  protected readonly initial = computed(() => [...this.name()][0] ?? '');
}

/**
 * The brand surface behind sign-in and sign-up (DESIGN §12): the pine gradient with soft mint and
 * teal lights drifting on an 18 s loop. Still with reduced motion. Text on it is white or mint.
 */
@Component({
  selector: 'mk-brand-backdrop',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-on-pine' },
  template: `
    <span class="light a" aria-hidden="true"></span>
    <span class="light b" aria-hidden="true"></span>
    <span class="light c" aria-hidden="true"></span>
    <ng-content />
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      overflow: hidden;
      background: var(--mk-backdrop-gradient);
      color: var(--mk-on-primary);
      isolation: isolate;
    }
    :host-context([data-theme='dark']) { color: var(--mk-on-surface); }
    .light {
      position: absolute;
      border-radius: 50%;
      pointer-events: none;
      z-index: -1;
      will-change: transform;
      animation: drift calc(var(--mk-slow) * 45) linear infinite;
    }
    .a {
      inline-size: 84vmax; block-size: 84vmax;
      inset-block-start: -42vmax; inset-inline-end: -36vmax;
      background: radial-gradient(closest-side, color-mix(in srgb, var(--mk-mint) 26%, transparent), transparent);
    }
    .b {
      inline-size: 100vmax; block-size: 100vmax;
      inset-block-start: 12vmax; inset-inline-start: -54vmax;
      background: radial-gradient(closest-side, var(--mk-backdrop-light), transparent);
      animation-delay: calc(var(--mk-slow) * -15);
      animation-direction: reverse;
    }
    .c {
      inline-size: 60vmax; block-size: 60vmax;
      inset-block-start: 8vmax; inset-inline-start: 25vw;
      background: radial-gradient(closest-side, color-mix(in srgb, var(--mk-on-primary) 6%, transparent), transparent);
      animation-delay: calc(var(--mk-slow) * -30);
    }
    :host-context([data-theme='dark']) .a {
      background: radial-gradient(closest-side, color-mix(in srgb, var(--mk-mint) 16%, transparent), transparent);
    }
    @keyframes drift {
      0% { transform: translate(0, 0); }
      25% { transform: translate(6vw, 4vh); }
      50% { transform: translate(-4vw, 7vh); }
      75% { transform: translate(-7vw, -3vh); }
      100% { transform: translate(0, 0); }
    }
    @media (prefers-reduced-motion: reduce) {
      .light { animation: none; }
    }
  `,
})
export class BrandBackdrop {}
