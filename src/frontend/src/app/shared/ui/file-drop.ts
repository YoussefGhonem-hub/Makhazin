import { ChangeDetectionStrategy, Component, booleanAttribute, inject, input, output, signal } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { formatNumber } from '../../core/i18n/format';
import { PreferencesService } from '../../core/theme/preferences.service';
import { uniqueId } from './ids';
import { Icon } from './icon/icon';

export interface RejectedFile {
  file: File;
  reason: 'type' | 'size';
}

/**
 * A drop zone for files: drag files onto it, or press it (a real button: Enter / Space open the
 * file chooser). `accept` and `maxSize` are checked before anything is sent; files that fail come
 * out through `rejected` with the reason, so the page can explain.
 *
 * ```html
 * <mk-file-drop accept=".xlsx,.csv" [maxSize]="10_000_000" (files)="upload($event)" (rejected)="explain($event)" />
 * ```
 */
@Component({
  selector: 'mk-file-drop',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'mk-file-drop',
    '[class.over]': 'over()',
    '[class.is-disabled]': 'disabled()',
    '(dragenter)': 'onDrag($event, true)',
    '(dragover)': 'onDrag($event, true)',
    '(dragleave)': 'onLeave($event)',
    '(drop)': 'onDrop($event)',
  },
  template: `
    <button type="button" class="zone" [disabled]="disabled()" [attr.aria-describedby]="hintId" (click)="picker.click()">
      <mk-icon [name]="icon()" [size]="28" />
      <span class="title">{{ label() || i18n.t(multiple() ? 'ui.dropFiles' : 'ui.dropFile') }}</span>
      <span class="hint" [id]="hintId">{{ hint() }}</span>
    </button>
    <input #picker type="file" hidden [accept]="accept()" [multiple]="multiple()" (change)="onPicked($event)" />
  `,
  styles: `
    :host { display: block; }
    .zone {
      display: grid;
      justify-items: center;
      gap: 6px;
      inline-size: 100%;
      padding: 24px 16px;
      border: 1.5px dashed var(--mk-outline);
      border-radius: var(--mk-card-radius);
      background: transparent;
      color: var(--mk-on-surface-variant);
      font: var(--mk-body);
      text-align: center;
      cursor: pointer;
      transition: background-color var(--mk-fast) var(--mk-ease-enter), border-color var(--mk-fast) var(--mk-ease-enter);
    }
    .zone:hover:not(:disabled) { background: color-mix(in srgb, var(--mk-primary) 5%, transparent); border-color: var(--mk-primary); }
    .zone:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    :host(.over) .zone { background: color-mix(in srgb, var(--mk-primary) 10%, transparent); border-color: var(--mk-primary); border-style: solid; color: var(--mk-primary); }
    .title { font: var(--mk-title-s); color: var(--mk-on-surface); }
    .hint { font: var(--mk-body-s); }
    :host(.is-disabled) { opacity: 0.5; }
    :host-context([data-density='desktop']) .zone { padding: 18px 16px; }
  `,
})
export class MkFileDrop {
  protected readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);

  /** File types, as for `<input type="file" accept>` (".xlsx,.csv", "image/*"). */
  readonly accept = input('');
  /** Largest file in bytes (0: no limit). */
  readonly maxSize = input(0);
  readonly multiple = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly label = input<string | null>(null);
  readonly icon = input<'upload' | 'paperclip' | 'file-up' | 'image'>('upload');

  readonly files = output<File[]>();
  readonly rejected = output<RejectedFile[]>();

  protected readonly over = signal(false);
  protected readonly hintId = uniqueId('mk-file-drop-hint');
  private depth = 0;

  protected hint(): string {
    const parts: string[] = [];
    if (this.accept()) parts.push(this.accept().split(',').map((t) => t.trim()).join(' · '));
    if (this.maxSize()) parts.push(this.i18n.t('ui.maxSize', { size: this.size(this.maxSize()) }));
    return parts.join(' — ');
  }

  protected onDrag(event: DragEvent, entering: boolean): void {
    if (this.disabled() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (event.type === 'dragenter') this.depth++;
    this.over.set(entering);
  }

  protected onLeave(event: DragEvent): void {
    if (this.disabled()) return;
    event.preventDefault();
    this.depth = Math.max(0, this.depth - 1);
    if (this.depth === 0) this.over.set(false);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.depth = 0;
    this.over.set(false);
    if (this.disabled()) return;
    this.take([...(event.dataTransfer?.files ?? [])]);
  }

  protected onPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.take([...(input.files ?? [])]);
    input.value = '';
  }

  /** Checks and emits files (also used by tests and by pages that paste files). */
  take(files: File[]): void {
    const list = this.multiple() ? files : files.slice(0, 1);
    const good: File[] = [];
    const bad: RejectedFile[] = [];
    for (const file of list) {
      if (!this.accepts(file)) bad.push({ file, reason: 'type' });
      else if (this.maxSize() && file.size > this.maxSize()) bad.push({ file, reason: 'size' });
      else good.push(file);
    }
    if (bad.length) this.rejected.emit(bad);
    if (good.length) this.files.emit(good);
  }

  private accepts(file: File): boolean {
    const accept = this.accept().trim();
    if (!accept) return true;
    const name = file.name.toLowerCase();
    return accept.split(',').some((raw) => {
      const rule = raw.trim().toLowerCase();
      if (rule.startsWith('.')) return name.endsWith(rule);
      if (rule.endsWith('/*')) return file.type.startsWith(rule.slice(0, -1));
      return file.type === rule;
    });
  }

  private size(bytes: number): string {
    const units = this.i18n.locale() === 'ar' ? ['بايت', 'ك.ب', 'م.ب', 'ج.ب'] : ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    return `${formatNumber(value, this.i18n.locale(), this.prefs.digitStyle(), { maximumFractionDigits: 1 })} ${units[unit]}`;
  }
}
