import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, TemplateRef, computed, contentChildren, inject, input, output } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { Icon } from './icon/icon';

export type ViewState = 'loading' | 'content' | 'empty' | 'error';

/** One state's content inside `<mk-state-switcher>`: `<ng-template mkState="empty">…</ng-template>`. */
@Directive({ selector: 'ng-template[mkState]' })
export class StateTemplate {
  readonly mkState = input.required<ViewState>();
  readonly template = inject(TemplateRef<unknown>);
}

/**
 * Crossfades between loading, content, empty and error instead of snapping (DESIGN §9). Only the
 * current state is built; the outgoing one fades out on top of the incoming one. The crossfade
 * stays with reduced motion: it is a state change, not decoration. Without an error template it
 * shows the error message with a Retry button.
 */
@Component({
  selector: 'mk-state-switcher',
  imports: [NgTemplateOutlet, TranslatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (state()) {
      @case ('loading') {
        <div class="layer" animate.enter="mk-state-enter" animate.leave="mk-state-leave" aria-busy="true">
          <ng-container [ngTemplateOutlet]="templateFor('loading')" />
        </div>
      }
      @case ('empty') {
        <div class="layer" animate.enter="mk-state-enter" animate.leave="mk-state-leave">
          <ng-container [ngTemplateOutlet]="templateFor('empty') ?? templateFor('content')" />
        </div>
      }
      @case ('error') {
        <div class="layer" animate.enter="mk-state-enter" animate.leave="mk-state-leave">
          @if (templateFor('error'); as errorTemplate) {
            <ng-container [ngTemplateOutlet]="errorTemplate" />
          } @else {
            <div class="error" role="alert">
              <span class="disc"><mk-icon name="exclamation-triangle" [size]="28" /></span>
              <p class="title">{{ 'errors.loadFailed' | t }}</p>
              @if (errorMessage()) {
                <p class="message">{{ errorMessage() }}</p>
              }
              <button type="button" class="mk-btn mk-btn--tonal" (click)="retry.emit()">
                <mk-icon name="refresh" [size]="18" />{{ 'common.retry' | t }}
              </button>
            </div>
          }
        </div>
      }
      @default {
        <div class="layer" animate.enter="mk-state-enter" animate.leave="mk-state-leave">
          <ng-container [ngTemplateOutlet]="templateFor('content')" />
        </div>
      }
    }
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(0, 1fr); min-inline-size: 0; }
    .layer { grid-area: 1 / 1; min-inline-size: 0; }
    .error {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 40px 24px;
      text-align: center;
    }
    .disc {
      display: grid;
      place-items: center;
      inline-size: 64px;
      block-size: 64px;
      border-radius: 50%;
      background: var(--mk-error-container);
      color: var(--mk-on-error-container);
    }
    .title { font: var(--mk-title-m); font-weight: 600; margin-block-start: 8px; }
    .message { font: var(--mk-body-m); color: var(--mk-on-surface-variant); max-inline-size: 360px; }
    button { margin-block-start: 12px; }
  `,
})
export class StateSwitcher {
  readonly state = input.required<ViewState>();
  readonly errorMessage = input<string | null>(null);
  readonly retry = output<void>();

  private readonly templates = contentChildren(StateTemplate);
  private readonly byState = computed(() => new Map(this.templates().map((t) => [t.mkState(), t.template])));

  protected templateFor(state: ViewState): TemplateRef<unknown> | null {
    return this.byState().get(state) ?? null;
  }
}
