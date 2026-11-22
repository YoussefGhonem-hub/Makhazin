import { ChangeDetectionStrategy, Component, Directive, ElementRef, inject, input } from '@angular/core';

/**
 * A form section: a card with a title, an optional description and a responsive grid of fields
 * (two columns on wide screens, one on phones). `wide` fields span the whole row.
 *
 * ```html
 * <mk-form-section [title]="'org.company.identity' | t">
 *   <mk-field …/>
 *   <mk-field class="wide" …/>
 * </mk-form-section>
 * ```
 */
@Component({
  selector: 'mk-form-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (title()) {
      <header>
        <h2 class="title">{{ title() }}</h2>
        @if (description()) {
          <p class="description">{{ description() }}</p>
        }
      </header>
    }
    <div class="grid" [class.single]="columns() === 1"><ng-content /></div>
  `,
  styles: `
    :host {
      display: block;
      padding: 20px;
      border-radius: var(--mk-card-radius);
      background: var(--mk-card);
    }
    :host-context([data-density='desktop']) {
      background: var(--mk-desktop-card);
      border: 1px solid var(--mk-outline-variant);
    }
    header { margin-block-end: 16px; }
    .title { font: var(--mk-title-m); font-weight: 600; }
    .description { font: var(--mk-body-m); color: var(--mk-on-surface-variant); margin-block-start: 4px; }
    .grid {
      display: grid;
      gap: 16px 20px;
      align-items: start;
      grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
    }
    .grid.single { grid-template-columns: 1fr; }
    .grid ::ng-deep > .wide { grid-column: 1 / -1; }
  `,
})
export class FormSection {
  readonly title = input<string | null>(null);
  readonly description = input<string | null>(null);
  readonly columns = input<1 | 2>(2);
}

/** The column every form sits in: sections stacked, at most 880px wide. */
@Component({
  selector: 'mk-form-layout',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ng-content />`,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
      max-inline-size: 880px;
      align-content: start;
    }
  `,
})
export class FormLayout {}

/**
 * Data-entry keyboard flow (SPEC §14): Enter in a single-line field moves to the next field
 * instead of submitting; Enter in the last field submits as usual.
 */
@Directive({
  selector: 'form[mkEnterNext]',
  host: { '(keydown.enter)': 'onEnter($event)' },
})
export class EnterNext {
  private readonly form = inject<ElementRef<HTMLFormElement>>(ElementRef).nativeElement;

  protected onEnter(event: Event): void {
    const target = event.target as HTMLElement;
    if (!(target instanceof HTMLInputElement) || ['checkbox', 'radio', 'submit', 'button'].includes(target.type)) {
      return;
    }
    const fields = Array.from(
      this.form.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [role=combobox]'),
    ).filter((el) => el.offsetParent !== null);
    const index = fields.indexOf(target);
    if (index >= 0 && index < fields.length - 1) {
      event.preventDefault();
      fields[index + 1].focus();
    }
  }
}
