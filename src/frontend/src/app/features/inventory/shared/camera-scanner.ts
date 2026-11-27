import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, model, output, signal, untracked, viewChild } from '@angular/core';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Icon } from '../../../shared/ui/icon/icon';

/** The part of the Shape Detection API the camera scanner uses (Chrome and Edge, Android and desktop). */
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code', 'data_matrix'];

function detector(): BarcodeDetectorConstructor | null {
  return (globalThis as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector ?? null;
}

/** Whether this browser can read barcodes from the camera (the button shows only then). */
export function cameraScanningSupported(): boolean {
  return !!detector() && !!globalThis.navigator?.mediaDevices?.getUserMedia;
}

/** The same code is not read twice within this time: a label stays in view for a while. */
const REPEAT_MS = 1500;

/**
 * Reads barcodes and QR codes with the phone's camera (the browser's own detector: no library, nothing leaves the device). It stays open
 * for one scan after the other; each code goes to the page, which answers on its own screen.
 */
@Component({
  selector: 'mk-inv-camera-scanner',
  imports: [TranslatePipe, MkDialog, MkDialogFooter, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'inventory.scan.camera' | t" width="30rem" sheet>
      @if (failed()) {
        <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'inventory.scan.cameraFailed' | t }}</p>
      } @else {
        <div class="frame">
          <video #video muted playsinline></video>
          <span class="aim" aria-hidden="true"></span>
        </div>
        <p class="last" role="status">
          @if (last(); as code) {
            <mk-icon name="check-circle" [size]="16" /><bdi dir="ltr">{{ code }}</bdi>
          } @else {
            {{ 'inventory.scan.cameraHint' | t }}
          }
        </p>
      }
      <ng-container mkDialogFooter>
        <button type="button" mkButton="filled" (click)="visible.set(false)">{{ 'common.done' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .frame { position: relative; overflow: hidden; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-highest); aspect-ratio: 4 / 3; }
    video { inline-size: 100%; block-size: 100%; object-fit: cover; }
    .aim { position: absolute; inset: 28% 12%; border: 2px solid var(--mk-mint); border-radius: var(--mk-field-radius); }
    .last { display: flex; align-items: center; gap: 6px; min-block-size: 24px; margin: 12px 0 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class CameraScanner {
  readonly visible = model(false);
  readonly scanned = output<string>();

  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  protected readonly failed = signal(false);
  protected readonly last = signal<string | null>(null);
  private stream: MediaStream | null = null;
  private frame = 0;
  private seen = { code: '', at: 0 };

  constructor() {
    effect(() => {
      const open = this.visible();
      const element = this.video()?.nativeElement ?? null;
      untracked(() => {
        if (open && element) void this.start(element);
        else if (!open) this.stop();
      });
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  private async start(video: HTMLVideoElement): Promise<void> {
    if (this.stream) return;
    const Detector = detector();
    this.last.set(null);
    this.failed.set(false);
    if (!Detector) {
      this.failed.set(true);
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (!this.visible()) {
        this.stop();
        return;
      }
      video.srcObject = this.stream;
      await video.play();
      const barcodes = new Detector({ formats: FORMATS });
      const read = async () => {
        if (!this.stream) return;
        const found = await barcodes.detect(video).catch(() => []);
        const code = found[0]?.rawValue;
        const now = performance.now();
        if (code && (code !== this.seen.code || now - this.seen.at > REPEAT_MS)) {
          this.seen = { code, at: now };
          this.last.set(code);
          globalThis.navigator?.vibrate?.(60);
          this.scanned.emit(code);
        }
        this.frame = requestAnimationFrame(() => void read());
      };
      void read();
    } catch {
      this.stop();
      this.failed.set(true);
    }
  }

  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
