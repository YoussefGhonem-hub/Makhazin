import { ChangeDetectionStrategy, Component, ElementRef, booleanAttribute, effect, input, output, signal, viewChild } from '@angular/core';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkIconButton } from '../../../shared/ui/button';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkSpinner } from '../../../shared/ui/spinner';
import { Scanner } from '../../../shared/pickers/scanner';
import { CameraScanner, cameraScanningSupported } from './camera-scanner';

/** What the last scan did: shown under the box and read out. */
export interface ScanFeedback {
  tone: 'success' | 'error';
  text: string;
  /** A new scan with the same text is announced again. */
  id: number;
}

/**
 * The scan box of the warehouse screens (flows, transfers, counts, labels): a hardware scanner typing into the box or anywhere on the
 * page, a code typed and Enter, or the phone's camera where the browser can read barcodes. The page answers with `feedback`. The soft
 * keyboard stays away until asked for, so a handheld's own scanner can be used with one hand.
 *
 * ```html
 * <mk-inv-scan-box [label]="'…' | t" [feedback]="feedback()" [busy]="scanning()" (scanned)="onScan($event)" />
 * ```
 */
@Component({
  selector: 'mk-inv-scan-box',
  imports: [TranslatePipe, MkInput, MkIconButton, Icon, MkSpinner, Scanner, CameraScanner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="box" (mkScanner)="emit($event)">
      <label class="mk-visually-hidden" [attr.for]="inputId()">{{ label() }}</label>
      <mk-icon name="scan-barcode" [size]="22" class="lead" />
      <input
        #box
        mkInput
        class="code"
        [id]="inputId()"
        type="text"
        dir="ltr"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        [attr.inputmode]="keyboard() ? 'text' : 'none'"
        enterkeyhint="done"
        [placeholder]="label()"
        [disabled]="disabled()"
        (keydown.enter)="onEnter($event)"
      />
      @if (busy()) {
        <mk-spinner [size]="20" [label]="'common.loading' | t" />
      }
      <button type="button" mkIconButton class="touch-only" [label]="'inventory.scan.keyboard' | t" [pressed]="keyboard()" [disabled]="disabled()" (click)="toggleKeyboard()"><mk-icon name="keyboard" /></button>
      @if (camera) {
        <button type="button" mkIconButton [label]="'inventory.scan.useCamera' | t" [disabled]="disabled()" (click)="filming.set(true)"><mk-icon name="camera" /></button>
      }
    </div>
    <p class="feedback" [attr.data-tone]="feedback()?.tone ?? null" role="status" aria-live="assertive">
      @if (feedback(); as f) {
        <mk-icon [name]="f.tone === 'success' ? 'check-circle' : 'exclamation-circle'" [size]="18" />
        <span dir="auto">{{ f.text }}</span>
      }
    </p>
    @if (camera) {
      <mk-inv-camera-scanner [(visible)]="filming" (scanned)="emit($event)" />
    }
  `,
  styles: `
    :host { display: grid; gap: 6px; }
    .box { position: relative; display: flex; align-items: center; gap: 4px; padding-inline: 14px 6px; min-block-size: 56px; border: 2px solid var(--mk-primary); border-radius: var(--mk-field-radius); background: var(--mk-card); }
    .lead { color: var(--mk-primary); }
    .code { flex: 1; min-inline-size: 0; border: 0; background: transparent; box-shadow: none; font: var(--mk-title-m); }
    .code:focus, .code:focus-visible { outline: none; box-shadow: none; }
    .box:focus-within { box-shadow: 0 0 0 3px var(--mk-state-focus); }
    :host-context([data-density='desktop']) .touch-only { display: none; }
    .feedback { display: flex; align-items: center; gap: 6px; min-block-size: 24px; margin: 0; font: var(--mk-body-m); }
    .feedback[data-tone='success'] { color: var(--mk-on-success); }
    .feedback[data-tone='error'] { color: var(--mk-error); font-weight: 600; }
  `,
})
export class ScanBox {
  readonly inputId = input('mk-inv-scan');
  readonly label = input.required<string>();
  readonly feedback = input<ScanFeedback | null>(null);
  readonly busy = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly autofocus = input(false, { transform: booleanAttribute });
  readonly scanned = output<string>();

  protected readonly camera = cameraScanningSupported();
  protected readonly filming = signal(false);
  protected readonly keyboard = signal(false);
  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');

  constructor() {
    effect(() => {
      if (this.autofocus() && !this.disabled()) setTimeout(() => this.focus());
    });
    effect(() => {
      const feedback = this.feedback();
      if (feedback?.tone === 'error') globalThis.navigator?.vibrate?.([80, 60, 80]);
    });
  }

  /** Puts the cursor in the box, ready for the next scan. */
  focus(): void {
    const input = this.box().nativeElement;
    input.focus({ preventScroll: true });
    input.select();
  }

  protected toggleKeyboard(): void {
    this.keyboard.update((v) => !v);
    setTimeout(() => this.focus());
  }

  protected onEnter(event: Event): void {
    event.preventDefault();
    const input = this.box().nativeElement;
    const code = input.value.trim();
    input.value = '';
    if (code) this.emit(code);
  }

  protected emit(code: string): void {
    if (!this.disabled()) this.scanned.emit(code);
  }
}
