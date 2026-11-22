import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { SamplesApi } from '../../core/api/api-documents';
import { ApiError } from '../../core/api/api-error';
import type { RemainingLineDto, SampleRequestDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { displayNumber } from '../../shared/document/lifecycle';
import { MkButton } from '../../shared/ui/button';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkNumberInput } from '../../shared/ui/number-input';
import { Skeleton } from '../../shared/ui/skeleton';

/** The lines to copy: only those with a quantity, never more than what remains. */
export function copyLines(rows: { line: RemainingLineDto; quantity: number | null }[]): { sourceLineId: string; quantity: number }[] {
  return rows.filter((r) => (r.quantity ?? 0) > 0).map((r) => ({ sourceLineId: r.line.sourceLineId, quantity: Math.min(r.quantity ?? 0, r.line.remaining) }));
}

/**
 * "Create fulfilment" from a request: each line with what was ordered, taken already and what is
 * left; the quantities to take now default to the remainder and cannot exceed it
 * (QUANTITY_EXCEEDS_REMAINING from the server is shown on the line).
 */
@Component({
  selector: 'mk-copy-from-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, NumberPipe, MkDialog, MkDialogFooter, MkButton, MkDatePicker, MkNumberInput, Field, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'samples.copy.title' | t: { number: number() }" width="40rem">
      <form id="mk-copy-form" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <mk-field for="copy-date" [label]="'samples.date' | t" [control]="form.controls.documentDate" required>
          <mk-date-picker inputId="copy-date" formControlName="documentDate" [clearable]="false" />
        </mk-field>
        @if (loading()) {
          <mk-skeleton height="120px" radius="14px" />
        } @else if (remaining().length === 0) {
          <p class="empty">{{ 'samples.copy.nothingLeft' | t }}</p>
        } @else {
          <table class="table">
            <thead>
              <tr>
                <th scope="col">{{ 'samples.description' | t }}</th>
                <th scope="col" class="num">{{ 'samples.copy.ordered' | t }}</th>
                <th scope="col" class="num">{{ 'samples.copy.taken' | t }}</th>
                <th scope="col" class="num">{{ 'samples.copy.remaining' | t }}</th>
                <th scope="col" class="num">{{ 'samples.copy.now' | t }}</th>
              </tr>
            </thead>
            <tbody formArrayName="lines">
              @for (line of remaining(); track line.sourceLineId; let i = $index) {
                <tr>
                  <td dir="auto">{{ line.description }}</td>
                  <td class="num"><bdi dir="ltr">{{ line.ordered | mkNumber: { maximumFractionDigits: 3 } }}</bdi></td>
                  <td class="num"><bdi dir="ltr">{{ line.taken | mkNumber: { maximumFractionDigits: 3 } }}</bdi></td>
                  <td class="num"><bdi dir="ltr">{{ line.remaining | mkNumber: { maximumFractionDigits: 3 } }}</bdi></td>
                  <td class="num now">
                    <mk-number-input [formControlName]="i" [min]="0" [max]="line.remaining" [fractionDigits]="3" [ariaLabel]="('samples.copy.now' | t) + ': ' + line.description" />
                  </td>
                </tr>
                @if (lineError()[line.sourceLineId]; as message) {
                  <tr class="line-error"><td colspan="5" role="alert">{{ message }}</td></tr>
                }
              }
            </tbody>
          </table>
        }
        @if (error()) {
          <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-copy-form" mkButton="filled" [loading]="saving()" [disabled]="!anything()">{{ 'samples.copy.create' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; }
    .now { inline-size: 130px; }
    .line-error td { color: var(--mk-error); font: var(--mk-body-s); border-block-end: 0; }
    .empty { margin: 0; color: var(--mk-on-surface-variant); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CopyFromDialog {
  private readonly api = inject(SamplesApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly request = input.required<SampleRequestDto>();
  /** The new fulfilment's id. */
  readonly created = output<string>();

  protected readonly remaining = signal<RemainingLineDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly lineError = signal<Record<string, string>>({});
  protected readonly form = new FormGroup({
    documentDate: new FormControl(new Date().toISOString().slice(0, 10), { nonNullable: true, validators: [Validators.required] }),
    lines: new FormArray<FormControl<number | null>>([]),
  });
  private readonly tick = signal(0);
  protected readonly number = computed(() => displayNumber(this.request()));
  protected readonly anything = computed(() => {
    this.tick();
    return this.form.controls.lines.getRawValue().some((q) => (q ?? 0) > 0);
  });

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      if (this.visible()) untracked(() => void this.load());
    });
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    this.lineError.set({});
    try {
      const lines = (await this.api.remaining(this.request().id)).filter((l) => l.remaining > 0);
      this.remaining.set(lines);
      const array = this.form.controls.lines;
      array.clear();
      for (const line of lines) array.push(new FormControl<number | null>(line.remaining, [Validators.min(0), Validators.max(line.remaining)]));
      this.tick.update((n) => n + 1);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected async create(): Promise<void> {
    if (this.form.invalid || !this.anything()) {
      this.form.markAllAsTouched();
      return;
    }
    const quantities = this.form.controls.lines.getRawValue();
    const lines = copyLines(this.remaining().map((line, i) => ({ line, quantity: quantities[i] })));
    this.saving.set(true);
    this.error.set(null);
    this.lineError.set({});
    try {
      const fulfilment = await this.api.copyFrom({ sourceRequestId: this.request().id, documentDate: this.form.getRawValue().documentDate, lines });
      this.notify.success('samples.copy.done', { number: displayNumber(fulfilment) });
      this.visible.set(false);
      this.created.emit(fulfilment.id);
    } catch (failure) {
      const error = ApiError.from(failure);
      const line = error.details['line'];
      if (error.code === 'QUANTITY_EXCEEDS_REMAINING' && typeof line === 'string') {
        this.lineError.set({ [line]: this.errors.describe(failure) });
        // Someone else took some in the meantime: show the new remainders.
        const fresh = await this.api.remaining(this.request().id).catch(() => null);
        if (fresh) this.remaining.update((list) => list.map((l) => fresh.find((f) => f.sourceLineId === l.sourceLineId) ?? l));
      } else {
        this.error.set(this.errors.describe(failure));
      }
    } finally {
      this.saving.set(false);
    }
  }
}
