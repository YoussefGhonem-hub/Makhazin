import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { createGlobalPositionStrategy } from '@angular/cdk/overlay';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  Injector,
  TemplateRef,
  ViewContainerRef,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { TranslatePipe } from '../../core/i18n/pipes';
import { ThemeService } from '../../core/theme/theme.service';
import { MkIconButton } from './button';
import { uniqueId } from './ids';
import { Icon } from './icon/icon';
import { leave } from './overlay-motion';

const FIELDS = 'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [role="combobox"]:not([disabled])';
const AUTO_FOCUS = FIELDS.split(', ').map((f) => `.mk-dialog__body ${f}`).join(', ') + ', .mk-dialog__footer button:not([disabled]), .mk-dialog__body button:not([disabled])';

/** Marks the footer of a `<mk-dialog>` (its action buttons). */
@Directive({ selector: '[mkDialogFooter]' })
export class MkDialogFooter {}

/** Marks extra header content of a `<mk-dialog>` (next to the title). */
@Directive({ selector: '[mkDialogHeader]' })
export class MkDialogHeader {}

/**
 * A modal dialog, drawer (side sheet at the inline end) or bottom sheet (WAI-ARIA APG dialog:
 * focus moves in and is trapped, Escape and the scrim close it, focus returns to what opened it).
 * The CDK dialog gives the behaviour; the look is styles/_overlays.scss. On touch, `sheet` (the
 * default for drawers) turns it into a bottom sheet.
 *
 * ```html
 * <mk-dialog [(visible)]="inviting" [header]="'users.invite' | t" width="32rem">
 *   …
 *   <ng-container mkDialogFooter>
 *     <button mkButton="text" (click)="inviting.set(false)">Cancel</button>
 *     <button mkButton="filled" (click)="send()">Send</button>
 *   </ng-container>
 * </mk-dialog>
 * ```
 */
@Component({
  selector: 'mk-dialog',
  imports: [MkIconButton, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #content>
      <div class="mk-dialog" [class.mk-dialog--sheet]="mode() === 'sheet'" [class.mk-dialog--drawer]="mode() === 'drawer'" [class]="styleClass()">
        @if (header() || closable()) {
          <div class="mk-dialog__header">
            <h2 [id]="titleId">{{ header() }}</h2>
            <ng-content select="[mkDialogHeader]" />
            @if (closable()) {
              <button type="button" mkIconButton [label]="'common.close' | t" (click)="close()"><mk-icon name="times" /></button>
            }
          </div>
        }
        <div class="mk-dialog__body">
          <ng-content />
        </div>
        <div class="mk-dialog__footer"><ng-content select="[mkDialogFooter]" /></div>
      </div>
    </ng-template>
  `,
})
export class MkDialog {
  private readonly dialog = inject(Dialog);
  private readonly theme = inject(ThemeService);
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly content = viewChild.required<TemplateRef<unknown>>('content');

  readonly visible = model(false);
  readonly header = input<string | null>(null);
  readonly kind = input<'dialog' | 'drawer'>('dialog');
  /** On touch, show as a bottom sheet (drawers do unless this is false). */
  readonly sheet = input<boolean | undefined, unknown>(undefined, { transform: (v: unknown) => (v === undefined ? undefined : booleanAttribute(v)) });
  readonly width = input<string | null>(null);
  readonly closable = input(true, { transform: booleanAttribute });
  /** Escape and the scrim close it (set false for forms that must be finished or cancelled). */
  readonly dismissable = input(true, { transform: booleanAttribute });
  readonly role = input<'dialog' | 'alertdialog'>('dialog');
  readonly ariaLabel = input<string | null>(null);
  readonly styleClass = input('');
  /** Fires after it closed, however that happened. */
  readonly closed = output<void>();

  protected readonly titleId = uniqueId('mk-dialog-title');
  protected readonly mode = computed<'dialog' | 'sheet' | 'drawer'>(() => {
    const touch = this.theme.density() === 'touch';
    const sheet = this.sheet() ?? this.kind() === 'drawer';
    if (touch && sheet) return 'sheet';
    return this.kind();
  });

  private ref: DialogRef<unknown, unknown> | null = null;
  private subscriptions: Subscription[] = [];
  private closing = false;

  constructor() {
    effect(() => {
      const visible = this.visible();
      untracked(() => (visible ? this.open() : this.close()));
    });
    inject(DestroyRef).onDestroy(() => {
      this.subscriptions.forEach((s) => s.unsubscribe());
      this.ref?.close();
    });
  }

  private open(): void {
    if (this.ref) return;
    const mode = this.mode();
    const position = createGlobalPositionStrategy(this.injector);
    if (mode === 'sheet') position.centerHorizontally().bottom('0');
    else if (mode === 'drawer') position.end('0').top('0');
    else position.centerHorizontally().centerVertically();
    const width = mode === 'sheet' ? '100%' : (this.width() ?? (mode === 'drawer' ? '28rem' : '32rem'));
    this.closing = false;
    const ref = this.dialog.open(this.content(), {
      viewContainerRef: this.viewContainer,
      role: this.role(),
      ariaLabelledBy: this.header() ? this.titleId : null,
      ariaLabel: this.header() ? null : this.ariaLabel(),
      ariaModal: true,
      width,
      maxWidth: mode === 'sheet' ? '640px' : 'calc(100vw - 32px)',
      maxHeight: mode === 'sheet' ? '92dvh' : mode === 'drawer' ? '100dvh' : 'calc(100dvh - 32px)',
      positionStrategy: position,
      direction: this.theme.dir(),
      panelClass: mode === 'sheet' ? 'mk-sheet-pane' : mode === 'drawer' ? 'mk-drawer-pane' : 'mk-dialog-pane',
      backdropClass: 'mk-backdrop',
      disableClose: true,
      // The first field of the body, else the first footer button (Cancel in a confirmation).
      autoFocus: AUTO_FOCUS,
      restoreFocus: true,
    });
    this.ref = ref;
    this.subscriptions = [
      ref.backdropClick.subscribe(() => this.dismissable() && this.close()),
      ref.keydownEvents.subscribe((event) => {
        if (event.key === 'Escape' && this.dismissable()) {
          event.preventDefault();
          this.close();
        }
      }),
      ref.closed.subscribe(() => this.afterClosed(ref)),
    ];
  }

  /** Closes with the exit motion. */
  close(): void {
    const ref = this.ref;
    if (!ref || this.closing) {
      if (this.visible()) this.visible.set(false);
      return;
    }
    this.closing = true;
    const pane = ref.overlayRef.overlayElement.querySelector('.mk-dialog');
    leave([pane, ref.overlayRef.backdropElement], '--mk-normal-exit', () => ref.close());
  }

  private afterClosed(ref: DialogRef<unknown, unknown>): void {
    if (this.ref !== ref) return;
    this.ref = null;
    this.subscriptions.forEach((s) => s.unsubscribe());
    this.subscriptions = [];
    if (this.visible()) this.visible.set(false);
    this.closed.emit();
  }
}
