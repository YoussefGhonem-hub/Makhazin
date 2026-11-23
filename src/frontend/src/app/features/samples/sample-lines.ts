import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MoneyPipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { LayoutService } from '../../core/theme/layout.service';
import { MkButton, MkIconButton } from '../../shared/ui/button';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MkNumberInput } from '../../shared/ui/number-input';
import { LineValues, lineTotal } from './sample-math';

export type LineForm = FormGroup<{
  id: FormControl<string | null>;
  description: FormControl<string>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  discountPercent: FormControl<number | null>;
  unitCost: FormControl<number | null>;
}>;

export function lineForm(line?: Partial<LineValues> & { id?: string | null }): LineForm {
  return new FormGroup({
    id: new FormControl<string | null>(line?.id ?? null),
    description: new FormControl(line?.description ?? '', { nonNullable: true, validators: [Validators.required, Validators.maxLength(300)] }),
    quantity: new FormControl<number | null>(line?.quantity ?? 1, [Validators.required, Validators.min(0.001)]),
    unitPrice: new FormControl<number | null>(line?.unitPrice ?? 0, [Validators.required, Validators.min(0)]),
    discountPercent: new FormControl<number | null>(line?.discountPercent ?? 0, [Validators.min(0), Validators.max(100)]),
    unitCost: new FormControl<number | null>(line?.unitCost ?? null, [Validators.min(0)]),
  });
}

/**
 * The lines of a sample request: description, quantity, unit price, discount % and (for users who
 * may see costs) unit cost, with the line total. A table on wide screens, one card per line on
 * phones. Read-only once the document left Draft.
 */
@Component({
  selector: 'mk-sample-lines',
  imports: [ReactiveFormsModule, TranslatePipe, MoneyPipe, NumberPipe, MkButton, MkIconButton, MkInput, MkNumberInput, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="lines" [attr.aria-labelledby]="'lines-title'">
      <header class="head">
        <h2 id="lines-title">{{ 'samples.lines' | t }}</h2>
        @if (!readonly()) {
          <button type="button" mkButton="tonal" size="sm" (click)="add()"><mk-icon name="plus" />{{ 'samples.addLine' | t }}</button>
        }
      </header>
      @if (lines().length === 0) {
        <p class="empty">{{ 'samples.noLines' | t }}</p>
      } @else if (layout.phone()) {
        <ol class="cards">
          @for (line of lines().controls; track line; let i = $index) {
            <li class="card" [formGroup]="line">
              <div class="card-head">
                <span class="index">{{ i + 1 | mkNumber }}</span>
                <span class="total"><bdi dir="ltr" class="mk-num">{{ total(line) | mkMoney: currency() }}</bdi></span>
                @if (!readonly()) {
                  <button type="button" mkIconButton [label]="'samples.removeLine' | t: { n: i + 1 }" (click)="remove(i)"><mk-icon name="trash" /></button>
                }
              </div>
              <mk-field [for]="'l' + i + '-desc'" [label]="'samples.description' | t" [control]="line.controls.description" required>
                <input mkInput [id]="'l' + i + '-desc'" formControlName="description" [readonly]="readonly()" dir="auto" />
              </mk-field>
              <div class="pair">
                <mk-field [for]="'l' + i + '-qty'" [label]="'samples.quantity' | t" [control]="line.controls.quantity" required>
                  <mk-number-input [inputId]="'l' + i + '-qty'" formControlName="quantity" [fractionDigits]="3" [min]="0" [readonly]="readonly()" />
                </mk-field>
                <mk-field [for]="'l' + i + '-price'" [label]="'samples.unitPrice' | t" [control]="line.controls.unitPrice" required>
                  <mk-number-input [inputId]="'l' + i + '-price'" formControlName="unitPrice" [fractionDigits]="2" [minFractionDigits]="2" [min]="0" [readonly]="readonly()" />
                </mk-field>
                <mk-field [for]="'l' + i + '-disc'" [label]="'samples.discount' | t" [control]="line.controls.discountPercent">
                  <mk-number-input [inputId]="'l' + i + '-disc'" formControlName="discountPercent" [fractionDigits]="2" [min]="0" [max]="100" suffix="%" [readonly]="readonly()" />
                </mk-field>
                @if (showCost()) {
                  <mk-field [for]="'l' + i + '-cost'" [label]="'samples.unitCost' | t" [control]="line.controls.unitCost">
                    <mk-number-input [inputId]="'l' + i + '-cost'" formControlName="unitCost" [fractionDigits]="2" [minFractionDigits]="2" [min]="0" [readonly]="readonly()" />
                  </mk-field>
                }
              </div>
            </li>
          }
        </ol>
      } @else {
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th scope="col" class="n">#</th>
                <th scope="col" class="desc">{{ 'samples.description' | t }}</th>
                <th scope="col" class="num">{{ 'samples.quantity' | t }}</th>
                <th scope="col" class="num">{{ 'samples.unitPrice' | t }}</th>
                <th scope="col" class="num pct">{{ 'samples.discount' | t }}</th>
                @if (showCost()) {
                  <th scope="col" class="num">{{ 'samples.unitCost' | t }}</th>
                }
                <th scope="col" class="num total">{{ 'samples.lineTotal' | t }}</th>
                @if (!readonly()) {
                  <th scope="col" class="tool"><span class="mk-visually-hidden">{{ 'common.actions' | t }}</span></th>
                }
              </tr>
            </thead>
            <tbody>
              @for (line of lines().controls; track line; let i = $index) {
                <tr [formGroup]="line">
                  <td class="n">{{ i + 1 | mkNumber }}</td>
                  @if (readonly()) {
                    <td dir="auto">{{ line.controls.description.value }}</td>
                    <td class="num"><bdi dir="ltr" class="mk-num">{{ line.controls.quantity.value | mkNumber: { maximumFractionDigits: 3 } }}</bdi></td>
                    <td class="num"><bdi dir="ltr" class="mk-num">{{ line.controls.unitPrice.value | mkNumber: { minimumFractionDigits: 2 } }}</bdi></td>
                    <td class="num"><bdi dir="ltr" class="mk-num">{{ (line.controls.discountPercent.value ?? 0) / 100 | mkNumber: { style: 'percent', maximumFractionDigits: 2 } }}</bdi></td>
                    @if (showCost()) {
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ line.controls.unitCost.value | mkNumber: { minimumFractionDigits: 2 } }}</bdi></td>
                    }
                  } @else {
                    <td>
                      <input mkInput formControlName="description" dir="auto" [attr.aria-label]="('samples.description' | t) + ' ' + (i + 1)" [attr.aria-invalid]="invalid(line.controls.description) || null" />
                    </td>
                    <td class="num">
                      <mk-number-input formControlName="quantity" [fractionDigits]="3" [min]="0" [ariaLabel]="('samples.quantity' | t) + ' ' + (i + 1)" />
                    </td>
                    <td class="num">
                      <mk-number-input formControlName="unitPrice" [fractionDigits]="2" [minFractionDigits]="2" [min]="0" [ariaLabel]="('samples.unitPrice' | t) + ' ' + (i + 1)" />
                    </td>
                    <td class="num">
                      <mk-number-input formControlName="discountPercent" [fractionDigits]="2" [min]="0" [max]="100" suffix="%" [ariaLabel]="('samples.discount' | t) + ' ' + (i + 1)" />
                    </td>
                    @if (showCost()) {
                      <td class="num">
                        <mk-number-input formControlName="unitCost" [fractionDigits]="2" [minFractionDigits]="2" [min]="0" [ariaLabel]="('samples.unitCost' | t) + ' ' + (i + 1)" />
                      </td>
                    }
                  }
                  <td class="num total"><bdi dir="ltr" class="mk-num">{{ total(line) | mkNumber: { minimumFractionDigits: 2, maximumFractionDigits: 2 } }}</bdi></td>
                  @if (!readonly()) {
                    <td class="tool">
                      <button type="button" mkIconButton [label]="'samples.removeLine' | t: { n: i + 1 }" (click)="remove(i)"><mk-icon name="trash" /></button>
                    </td>
                  }
                </tr>
                @if (lineError(line); as message) {
                  <tr class="line-error">
                    <td></td>
                    <td [attr.colspan]="columns() - 1" role="alert">{{ message }}</td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
      }
    </section>
  `,
  styles: `
    :host { display: block; }
    .lines { display: grid; gap: 12px; padding: 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .lines { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .head { display: flex; align-items: center; gap: 12px; }
    h2 { flex: 1; margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .empty { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .table-wrap { overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 700px; border-collapse: collapse; font: var(--mk-body); table-layout: fixed; }
    .desc { inline-size: auto; }
    th { padding: 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; white-space: nowrap; border-block-end: 1px solid var(--mk-outline-variant); }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); vertical-align: middle; }
    .num { text-align: end; inline-size: 104px; }
    .pct { inline-size: 88px; }
    .n { inline-size: 28px; padding-inline: 4px; color: var(--mk-on-surface-variant); }
    .total { inline-size: 104px; font-weight: 600; }
    .tool { inline-size: 44px; padding-inline: 0; text-align: end; }
    td { padding-inline: 4px; }
    .line-error td { padding-block: 0 8px; border-block-end: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .cards { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }
    .card { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); }
    .card-head { display: flex; align-items: center; gap: 8px; }
    .index { display: grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: 50%; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-m); }
    .card-head .total { flex: 1; font: var(--mk-title-s); }
    .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  `,
})
export class SampleLines implements OnInit {
  protected readonly layout = inject(LayoutService);
  private readonly destroyRef = inject(DestroyRef);

  readonly lines = input.required<FormArray<LineForm>>();
  readonly readonly = input(false);
  readonly showCost = input(false);
  readonly currency = input('EGP');

  /** Bumped on every change, so totals and errors re-read the form. */
  private readonly tick = signal(0);

  ngOnInit(): void {
    const subscription = this.lines().events.subscribe(() => this.tick.update((n) => n + 1));
    this.destroyRef.onDestroy(() => subscription.unsubscribe());
  }

  protected columns(): number {
    return 6 + (this.showCost() ? 1 : 0) + (this.readonly() ? 0 : 1);
  }

  protected total(line: LineForm): number {
    this.tick();
    return lineTotal(line.getRawValue());
  }

  protected invalid(control: FormControl<unknown>): boolean {
    this.tick();
    return control.invalid && control.touched;
  }

  /** The first error of a line (the table has no room under each cell). */
  protected lineError(line: LineForm): string | null {
    this.tick();
    for (const control of Object.values(line.controls)) {
      if (control.invalid && control.touched && control.errors) {
        return this.message(Object.keys(control.errors)[0], control.errors);
      }
    }
    return null;
  }

  /** The page hands in its translator for line errors. */
  readonly describe = input<(code: string, errors: Record<string, unknown>) => string>((code) => code);

  private message(code: string, errors: Record<string, unknown>): string {
    return this.describe()(code, errors);
  }

  add(): void {
    this.lines().push(lineForm());
    queueMicrotask(() => {
      const index = this.lines().length;
      document.querySelector<HTMLInputElement>(`mk-sample-lines tbody tr:nth-last-child(1) input, #l${index - 1}-desc`)?.focus();
    });
  }

  remove(index: number): void {
    this.lines().removeAt(index);
    this.lines().markAsDirty();
  }
}
