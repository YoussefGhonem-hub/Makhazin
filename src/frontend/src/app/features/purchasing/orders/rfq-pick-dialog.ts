import { ChangeDetectionStrategy, Component, inject, model, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkSelect } from '../../../shared/ui/select';
import { docSearch } from '../shared/doc-search';

/**
 * "Copy from an RFQ" on a new order: an order comes from an RFQ through its comparison (the award
 * makes one order per winning vendor at the quoted prices), so this picks a released RFQ and opens
 * its comparison.
 */
@Component({
  selector: 'mk-pu-rfq-pick-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkSelect, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'purchasing.order.fromRfq' | t" width="32rem">
      <form id="pu-rfq-pick" class="form" (ngSubmit)="open()" novalidate>
        <p class="hint">{{ 'purchasing.order.fromRfqHint' | t }}</p>
        <mk-field for="pu-rfq-pick-select" [label]="'purchasing.types.rfq' | t" [control]="rfq" required>
          <mk-select inputId="pu-rfq-pick-select" [formControl]="rfq" [search]="search" [placeholder]="'purchasing.order.pickRfq' | t" />
        </mk-field>
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="pu-rfq-pick" mkButton="filled" [loading]="busy()"><mk-icon name="git-compare" />{{ 'purchasing.rfq.compare' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class RfqPickDialog {
  private readonly router = inject(Router);
  readonly visible = model(false);
  protected readonly busy = signal(false);
  protected readonly rfq = new FormControl<string | null>(null, Validators.required);
  protected readonly search = docSearch('pu.rfqs');

  protected async open(): Promise<void> {
    if (this.rfq.invalid) {
      this.rfq.markAsTouched();
      return;
    }
    this.busy.set(true);
    this.visible.set(false);
    await this.router.navigate(['/purchasing/rfqs', this.rfq.value, 'compare']);
    this.busy.set(false);
  }
}
