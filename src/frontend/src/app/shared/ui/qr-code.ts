import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { encode } from 'uqr';

/**
 * A QR code drawn as one SVG path (uqr computes the modules), so nothing has to bypass Angular's
 * sanitiser. Dark modules use the ink colour on a white quiet zone, whatever the theme, so phone
 * cameras always read it.
 */
@Component({
  selector: 'mk-qr-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'img', '[attr.aria-label]': 'label()' },
  template: `
    <svg [attr.viewBox]="'0 0 ' + qr().size + ' ' + qr().size" shape-rendering="crispEdges" aria-hidden="true">
      <rect [attr.width]="qr().size" [attr.height]="qr().size" class="ground" />
      <path [attr.d]="qr().path" class="modules" />
    </svg>
  `,
  styles: `
    :host { display: block; }
    svg { display: block; inline-size: 100%; block-size: 100%; }
    .ground { fill: var(--mk-surface-container-lowest); }
    :host-context([data-theme='dark']) .ground { fill: var(--mk-on-surface); }
    .modules { fill: var(--mk-ink); }
  `,
})
export class QrCode {
  readonly value = input.required<string>();
  readonly label = input('');

  protected readonly qr = computed(() => {
    const result = encode(this.value(), { border: 2, ecc: 'M' });
    let path = '';
    result.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) path += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { size: result.size, path };
  });
}
