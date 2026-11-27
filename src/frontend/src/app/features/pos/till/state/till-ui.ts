import { Injectable, signal } from '@angular/core';
import type { TillReceiptRecord } from '../receipt/receipt-record';

/** The till's dialogs and panels (one at a time). */
export type TillDialog =
  | 'payment'
  | 'customer'
  | 'quantity'
  | 'discount'
  | 'documentDiscount'
  | 'price'
  | 'cash'
  | 'close'
  | 'report'
  | 'return'
  | 'receipt'
  | 'receipts'
  | 'queue'
  | 'help';

/** Which dialog is open, the receipt to show, and the barcode box's focus requests. */
@Injectable({ providedIn: 'root' })
export class TillUi {
  readonly dialog = signal<TillDialog | null>(null);
  /** The receipt the receipt dialog shows (the sale just paid, or one picked to reprint). */
  readonly receipt = signal<TillReceiptRecord | null>(null);
  /** Moves each time the barcode box should take the focus back. */
  readonly focusRequest = signal(0);

  open(dialog: TillDialog): void {
    this.dialog.set(dialog);
  }

  close(dialog?: TillDialog): void {
    if (!dialog || this.dialog() === dialog) {
      this.dialog.set(null);
      this.refocus();
    }
  }

  showReceipt(record: TillReceiptRecord): void {
    this.receipt.set(record);
    this.dialog.set('receipt');
  }

  refocus(): void {
    this.focusRequest.update((n) => n + 1);
  }
}
