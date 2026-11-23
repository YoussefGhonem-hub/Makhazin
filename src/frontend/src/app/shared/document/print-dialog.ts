import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, model, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { PrintApi } from '../../core/api/api-workspace';
import type { PrintTemplateDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { saveBlob } from '../data-grid/saved-filters';
import { MkButton } from '../ui/button';
import { MkDialog, MkDialogFooter } from '../ui/dialog';
import { Field } from '../ui/form/field';
import { Icon } from '../ui/icon/icon';
import type { SelectOption } from '../ui/options';
import { MkSelect } from '../ui/select';
import { MkSpinner } from '../ui/spinner';

/** The label of a print template: its name, paper and language ("A4 · A4 · Bilingual"). */
export function templateOptions(templates: PrintTemplateDto[], t: (key: string) => string): SelectOption<string>[] {
  return templates.map((tpl) => ({
    value: tpl.id,
    label: tpl.name,
    hint: `${t('print.papers.' + tpl.paper)} · ${t('print.languages.' + tpl.language)}`,
  }));
}

/**
 * Print preview: pick a template (the type's default first), see the PDF the server renders, then
 * print it or download it.
 */
@Component({
  selector: 'mk-print-dialog',
  imports: [TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkSelect, Field, Icon, MkSpinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'print.title' | t: { number: number() }" width="min(960px, calc(100vw - 32px))" (closed)="clear()">
      <div class="bar">
        <mk-field for="print-template" [label]="'print.template' | t">
          <mk-select inputId="print-template" [options]="options()" [value]="templateId()" (valueChange)="choose($any($event))" />
        </mk-field>
      </div>
      <div class="preview" [attr.aria-busy]="loading() || null">
        @if (loading()) {
          <div class="state"><mk-spinner [size]="28" [label]="'print.rendering' | t" /></div>
        } @else if (error()) {
          <div class="state error" role="alert"><mk-icon name="exclamation-circle" [size]="20" />{{ error() }}</div>
        } @else if (url()) {
          <iframe #frame [src]="url()" [title]="'print.preview' | t"></iframe>
        }
      </div>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.close' | t }}</button>
        <button type="button" mkButton="outlined" [disabled]="!blob()" (click)="download()"><mk-icon name="download" />{{ 'print.download' | t }}</button>
        <button type="button" mkButton="filled" [disabled]="!blob()" (click)="print()"><mk-icon name="print" />{{ 'print.print' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .bar { display: grid; grid-template-columns: minmax(0, 320px); margin-block-end: 12px; }
    .preview { block-size: min(70dvh, 820px); border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); overflow: hidden; background: var(--mk-surface-container); }
    iframe { inline-size: 100%; block-size: 100%; border: 0; background: #fff; }
    .state { display: grid; place-items: center; block-size: 100%; gap: 8px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .state.error { display: flex; justify-content: center; align-items: center; color: var(--mk-error); }
  `,
})
export class PrintDialog {
  private readonly api = inject(PrintApi);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');

  readonly visible = model(false);
  readonly typeKey = input.required<string>();
  readonly documentId = input.required<string>();
  /** For the title and the file name. */
  readonly number = input('');

  protected readonly templates = signal<PrintTemplateDto[]>([]);
  protected readonly templateId = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly blob = signal<{ blob: Blob; fileName: string | null } | null>(null);
  private objectUrl: string | null = null;
  protected readonly url = signal<SafeResourceUrl | null>(null);
  private seq = 0;

  protected readonly options = computed(() => templateOptions(this.templates(), (k) => this.i18n.t(k)));

  constructor() {
    effect(() => {
      if (this.visible()) untracked(() => void this.open());
    });
    inject(DestroyRef).onDestroy(() => this.clear());
  }

  private async open(): Promise<void> {
    this.error.set(null);
    try {
      const templates = await this.api.templates(this.typeKey());
      this.templates.set(templates);
      const chosen = templates.find((t) => t.isDefault) ?? templates[0] ?? null;
      this.templateId.set(chosen?.id ?? null);
      await this.render();
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected choose(id: string | null): void {
    if (!id || id === this.templateId()) return;
    this.templateId.set(id);
    void this.render();
  }

  private async render(): Promise<void> {
    const seq = ++this.seq;
    this.loading.set(true);
    this.error.set(null);
    try {
      const file = await this.api.pdf(this.typeKey(), this.documentId(), this.templateId());
      if (seq !== this.seq) return;
      this.revoke();
      this.blob.set(file);
      this.objectUrl = URL.createObjectURL(file.blob);
      this.url.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.objectUrl));
    } catch (failure) {
      if (seq === this.seq) this.error.set(this.errors.describe(failure));
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }

  protected download(): void {
    const file = this.blob();
    if (file) saveBlob(file.blob, file.fileName ?? `${this.number() || 'document'}.pdf`);
  }

  protected print(): void {
    const frame = this.frame()?.nativeElement;
    try {
      frame?.contentWindow?.focus();
      frame?.contentWindow?.print();
    } catch {
      // Some PDF viewers do not allow scripting; open it in a tab to print from there.
      if (this.objectUrl) window.open(this.objectUrl, '_blank', 'noopener');
    }
  }

  protected clear(): void {
    this.seq++;
    this.revoke();
    this.blob.set(null);
    this.url.set(null);
  }

  private revoke(): void {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }
}
