import { ChangeDetectionStrategy, Component, booleanAttribute, input } from '@angular/core';

/**
 * The tear line of a ticket: a dashed line (6px dashes, 5px gaps, 1.5px) between two 10px
 * half-circle notches in the colour of the page behind (`--mk-notch`).
 */
@Component({
  selector: 'mk-ticket-perforation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `<span class="line"></span>`,
  styles: `
    :host {
      position: relative;
      display: block;
      block-size: 20px;
      flex: none;
    }
    :host::before,
    :host::after {
      content: '';
      position: absolute;
      inset-block-start: 0;
      inline-size: 20px;
      block-size: 20px;
      border-radius: 50%;
      background: var(--mk-notch);
    }
    :host::before { inset-inline-start: -10px; }
    :host::after { inset-inline-end: -10px; }
    .line {
      position: absolute;
      inset-inline: 16px;
      inset-block-start: calc(50% - 0.75px);
      block-size: 1.5px;
      border-radius: 1px;
      background: repeating-linear-gradient(
        to right,
        var(--mk-perforation, var(--mk-outline-variant)) 0 6px,
        transparent 6px 11px
      );
    }
  `,
})
export class TicketPerforation {}

/**
 * The queue-ticket card, the design's signature (DESIGN §9): a top part, a perforated tear line with
 * a notch on each side, and a stub below (`<div mkStub>`). `pine` for the one hero ticket on a
 * screen, plain card colour elsewhere. Radius 20.
 *
 * ```html
 * <mk-ticket-card pine>
 *   <h2>Today</h2>
 *   <div mkStub>…</div>
 * </mk-ticket-card>
 * ```
 */
@Component({
  selector: 'mk-ticket-card',
  imports: [TicketPerforation],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-ticket', '[class.mk-ticket--pine]': 'pine()', '[class.mk-on-pine]': 'pine()' },
  template: `
    <div class="body"><ng-content /></div>
    @if (stub()) {
      <mk-ticket-perforation />
      <div class="stub"><ng-content select="[mkStub]" /></div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      border-radius: var(--mk-ticket-radius);
      background: var(--mk-card);
      color: var(--mk-on-surface);
      overflow: hidden;
      --mk-perforation: var(--mk-outline-variant);
    }
    :host-context([data-density='desktop']):not(.mk-ticket--pine) {
      background: var(--mk-desktop-card);
      border: 1px solid var(--mk-outline-variant);
    }
    :host(.mk-ticket--pine) {
      background: var(--mk-primary);
      color: var(--mk-on-primary);
      --mk-perforation: color-mix(in srgb, var(--mk-on-primary) 45%, transparent);
      --mk-icon-knockout: var(--mk-primary);
    }
    .body,
    .stub {
      padding: 20px;
      min-inline-size: 0;
    }
    .stub {
      padding-block-start: 12px;
    }
  `,
})
export class TicketCard {
  readonly pine = input(false, { transform: booleanAttribute });
  /** False hides the tear line and the stub. */
  readonly stub = input(true, { transform: booleanAttribute });
}
