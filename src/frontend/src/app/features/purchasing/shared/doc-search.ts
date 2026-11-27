import { inject } from '@angular/core';
import { ListsApi } from '../../../core/api/api-workspace';
import type { ListFilter } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { Lookups } from '../../../shared/lookups/lookups';
import { displayNumber } from '../../../shared/document/lifecycle';
import type { SelectOption } from '../../../shared/ui/options';
import { PuNames } from './pu-names';

/** A purchasing list row as a document picker reads it. */
export interface PuDocRow {
  id: string;
  number: string | null;
  draftReference: string;
  documentDate: string;
  vendorId?: string;
  partnerId?: string;
  currencyCode?: string;
}

/** The option of a document: its number, then the vendor and the date. */
export function docOption(row: PuDocRow, vendor: string): SelectOption<string> {
  return { value: row.id, label: displayNumber(row), hint: [vendor, row.documentDate].filter(Boolean).join(' · '), icon: 'file-text' };
}

/** A search of vendors for `<mk-select [search] multiple>` (several vendors of an RFQ). Call in an injection context. */
export function vendorSearch(): (query: string) => Promise<SelectOption<string>[]> {
  const lookups = inject(Lookups);
  const i18n = inject(I18n);
  return async (query: string) =>
    (await lookups.searchPartners(query, 'Vendor')).map((p) => ({ value: p.id, label: i18n.name(p), hint: p.code, icon: 'building' as const }));
}

/**
 * A server search for `<mk-select [search]>` over one of the module's lists (`pu.orders`…): posted
 * documents only by default, optionally of one vendor, newest first. Call in an injection context.
 */
export function docSearch(
  listKey: string,
  options: { status?: string | null; filters?: () => ListFilter[] } = {},
): (query: string) => Promise<SelectOption<string>[]> {
  const lists = inject(ListsApi);
  const names = inject(PuNames);
  const status = options.status === undefined ? 'Posted' : options.status;
  return async (query: string) => {
    const filters: ListFilter[] = [...(status ? [{ field: 'status', op: 'eq', value: status }] : []), ...(options.filters?.() ?? [])];
    const result = await lists.query(listKey, {
      page: 1,
      pageSize: 20,
      search: query.trim() || null,
      filters,
      sort: [{ field: 'documentDate', desc: true }],
      includeCustomFields: false,
    });
    const rows = result.items as unknown as PuDocRow[];
    // Ask the vendors' names first, so the labels have them on the next search.
    return rows.map((r) => docOption(r, names.partner(r.vendorId ?? r.partnerId)));
  };
}
