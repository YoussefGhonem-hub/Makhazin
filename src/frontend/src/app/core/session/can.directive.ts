import { Directive, TemplateRef, ViewContainerRef, effect, inject, input } from '@angular/core';
import { SessionService } from './session.service';

/**
 * Shows its content only when the user holds the permission (and the owning module is on):
 *
 * ```html
 * <button *mkCan="'identity.users.create'">Invite</button>
 * <a *mkCan="'org.branches.view'; module: 'organization'; else noAccess">…</a>
 * <a *mkCan="['sa.orders.view', 'sa.invoices.view']; module: 'sales'">…</a>   (any of)
 * ```
 *
 * It follows permission changes live (a role edit, a tenant switch).
 */
@Directive({ selector: '[mkCan]' })
export class CanDirective {
  private readonly session = inject(SessionService);
  private readonly template = inject(TemplateRef<unknown>);
  private readonly container = inject(ViewContainerRef);

  /** A permission key, or a list of which at least one is needed. */
  readonly mkCan = input<string | readonly string[] | null | undefined>();
  readonly mkCanModule = input<string | null | undefined>();
  readonly mkCanElse = input<TemplateRef<unknown> | null | undefined>();

  private shown: boolean | null = null;

  constructor() {
    effect(() => {
      const permission = this.mkCan();
      const allowed = Array.isArray(permission) ? this.session.canAny(permission, this.mkCanModule()) : this.session.can(permission as string | null | undefined, this.mkCanModule());
      const otherwise = this.mkCanElse();
      if (allowed === this.shown) {
        return;
      }
      this.shown = allowed;
      this.container.clear();
      if (allowed) {
        this.container.createEmbeddedView(this.template);
      } else if (otherwise) {
        this.container.createEmbeddedView(otherwise);
      }
    });
  }
}
