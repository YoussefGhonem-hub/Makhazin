import { inject } from '@angular/core';
import { formatAmount, formatDate, formatNumber } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { PreferencesService } from '../../../core/theme/preferences.service';
import type { ExportRequest, GridColumn } from '../../../shared/data-grid/data-grid.types';
import { downloadCsv } from '../../../shared/data-grid/saved-filters';

/** The text of a cell in an exported or printed list. */
export function cellText<T>(row: T, column: GridColumn<T>, words: { yes: string; no: string }, format: (value: number, column: GridColumn<T>) => string, date: (value: string) => string): string {
  const value = column.value ? column.value(row) : (row as Record<string, unknown>)[column.field];
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? words.yes : words.no;
  if (typeof value === 'number') return format(value, column);
  if (column.type === 'date' || column.type === 'datetime') return date(String(value));
  return String(value);
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A page that holds one table, for the browser's print dialog (also its "save as PDF"). */
export function printHtml(title: string, dir: 'rtl' | 'ltr', header: string[], rows: string[][], numeric: boolean[]): string {
  const cell = (tag: 'th' | 'td', text: string, i: number) => `<${tag}${numeric[i] ? ' class="n"' : ''}>${numeric[i] && tag === 'td' ? `<bdi dir="ltr">${escapeHtml(text)}</bdi>` : escapeHtml(text)}</${tag}>`;
  return `<!doctype html><html dir="${dir}" lang="${dir === 'rtl' ? 'ar' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font:12px "Segoe UI",Tahoma,sans-serif;margin:24px}h1{font-size:16px}table{inline-size:100%;border-collapse:collapse}
th,td{border-block-end:1px solid;padding:4px 6px;text-align:start;vertical-align:top}.n{text-align:end;font-variant-numeric:tabular-nums}thead{display:table-header-group}tr{break-inside:avoid}
</style></head><body><h1>${escapeHtml(title)}</h1><table><thead><tr>${header.map((h, i) => cell('th', h, i)).join('')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((text, i) => cell('td', text, i)).join('')}</tr>`)
    .join('')}</tbody></table></body></html>`;
}

function print(html: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.position = 'fixed';
  frame.style.inlineSize = '0';
  frame.style.blockSize = '0';
  frame.style.border = '0';
  frame.srcdoc = html;
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  };
  document.body.appendChild(frame);
  setTimeout(() => frame.remove(), 60_000);
}

/**
 * The export menu of a list the server has no export for (recurring entries, currencies, unit codes…):
 * Excel downloads what is on screen as CSV, PDF opens the browser's print dialog with the same table.
 * Call in an injection context.
 */
export function exportRows<T>(fileName: string, titleKey: string): (request: ExportRequest<T>) => void {
  const i18n = inject(I18n);
  const prefs = inject(PreferencesService);
  return (request) => {
    const words = { yes: i18n.t('common.yes'), no: i18n.t('common.no') };
    const header = request.columns.map((c) => c.label ?? i18n.t(c.headerKey));
    if (request.format === 'xlsx') {
      const raw = (value: number) => String(value);
      downloadCsv(`${fileName}.csv`, header, request.rows.map((row) => request.columns.map((c) => cellText(row, c, words, raw, (d) => d))));
      return;
    }
    const locale = prefs.locale();
    const digits = prefs.digitStyle();
    const format = (value: number, column: GridColumn<T>) => (column.type === 'money' ? formatAmount(value, column.currency, locale, digits) : formatNumber(value, locale, digits, { maximumFractionDigits: 8 }));
    const rows = request.rows.map((row) => request.columns.map((c) => cellText(row, c, words, format, (d) => formatDate(d, locale, digits))));
    print(printHtml(i18n.t(titleKey), locale === 'ar' ? 'rtl' : 'ltr', header, rows, request.columns.map((c) => c.type === 'money' || c.type === 'number')));
  };
}
