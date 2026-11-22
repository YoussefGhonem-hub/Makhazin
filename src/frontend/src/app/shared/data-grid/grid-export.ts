import { inject } from '@angular/core';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import type { ExportRequest, GridColumn } from './data-grid.types';
import { downloadCsv } from './saved-filters';

function cellText<T>(row: T, column: GridColumn<T>, i18n: I18n): string {
  const value = column.value ? column.value(row) : (row as Record<string, unknown>)[column.field];
  if (value === null || value === undefined) return '';
  const option = column.options?.find((o) => o.value === String(value));
  if (option) return option.label ?? (option.labelKey ? i18n.t(option.labelKey) : option.value);
  if (typeof value === 'boolean') return i18n.t(value ? 'common.yes' : 'common.no');
  return String(value);
}

/**
 * The export hook for `<mk-data-grid [exporter]>` until the server-side Excel/PDF export (P4):
 * Excel downloads what is on screen as CSV; PDF says it is coming.
 */
export function gridExporter<T>(fileName: string): (request: ExportRequest<T>) => void {
  const i18n = inject(I18n);
  const notify = inject(Notify);
  return (request) => {
    if (request.format === 'pdf') {
      notify.info('grid.pdfLater');
      return;
    }
    downloadCsv(
      `${fileName}.csv`,
      request.columns.map((c) => i18n.t(c.headerKey)),
      request.rows.map((row) => request.columns.map((c) => cellText(row, c, i18n))),
    );
  };
}
