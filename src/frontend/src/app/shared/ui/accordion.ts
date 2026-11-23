import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, model, signal } from '@angular/core';
import { uniqueId } from './ids';
import { Icon } from './icon/icon';

/**
 * An accordion (WAI-ARIA APG accordion): each header is a button with `aria-expanded` inside a
 * heading; the panel is a labelled region. `multi` lets several stay open.
 *
 * ```html
 * <mk-accordion>
 *   <mk-accordion-item [header]="'…' | t" expanded>…</mk-accordion-item>
 * </mk-accordion>
 * ```
 */
@Component({
  selector: 'mk-accordion',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-accordion' },
  template: `<ng-content />`,
  styles: `
    :host { display: block; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); overflow: hidden; background: var(--mk-card); }
  `,
})
export class MkAccordion {
  readonly multi = input(false, { transform: booleanAttribute });
  /** The open item when only one may be open (null: all closed; undefined: as the items start). */
  readonly openItem = signal<MkAccordionItem | null | undefined>(undefined);
}

@Component({
  selector: 'mk-accordion-item',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-accordion-item', '[class.open]': 'isOpen()' },
  template: `
    <div class="heading" role="heading" [attr.aria-level]="level()">
      <button type="button" class="header" [id]="headerId" [attr.aria-expanded]="isOpen()" [attr.aria-controls]="panelId" [disabled]="disabled()" (click)="toggle()">
        <span class="title">{{ header() }}</span>
        <ng-content select="[mkAccordionHeader]" />
        <mk-icon class="caret" name="chevron-down" [size]="18" />
      </button>
    </div>
    <div class="panel" role="region" [id]="panelId" [attr.aria-labelledby]="headerId" [hidden]="!isOpen()">
      @if (isOpen()) {
        <div class="body"><ng-content /></div>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    :host + :host { border-block-start: 1px solid var(--mk-outline-variant); }
    .heading { margin: 0; font: inherit; }
    .header {
      display: flex;
      align-items: center;
      gap: 12px;
      inline-size: 100%;
      min-block-size: 56px;
      padding-inline: 16px;
      border: 0;
      background: transparent;
      color: var(--mk-on-surface);
      font: var(--mk-title-m);
      text-align: start;
      cursor: pointer;
    }
    .header:hover:not(:disabled) { background: color-mix(in srgb, var(--mk-on-surface) 5%, transparent); }
    .header:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: -2px; }
    .header:disabled { opacity: 0.45; cursor: default; }
    .title { flex: 1 1 auto; min-inline-size: 0; }
    .caret { color: var(--mk-on-surface-variant); transition: transform var(--mk-normal) var(--mk-ease-standard); }
    :host(.open) .caret { transform: rotate(180deg); }
    .body { padding: 0 16px 16px; animation: mk-fade-in var(--mk-normal) var(--mk-ease-enter) both; }
    :host-context([data-density='desktop']) .header { min-block-size: 44px; font: var(--mk-title-s); }
  `,
})
export class MkAccordionItem {
  private readonly accordion = inject(MkAccordion, { optional: true });
  readonly header = input.required<string>();
  readonly expanded = model(false);
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly level = input(3);

  protected readonly headerId = uniqueId('mk-accordion-header');
  protected readonly panelId = uniqueId('mk-accordion-panel');
  protected readonly isOpen = computed(() => {
    if (!this.accordion || this.accordion.multi()) return this.expanded();
    const open = this.accordion.openItem();
    return open === undefined ? this.expanded() : open === this;
  });

  toggle(): void {
    const next = !this.isOpen();
    this.expanded.set(next);
    if (this.accordion && !this.accordion.multi()) this.accordion.openItem.set(next ? this : null);
  }
}
