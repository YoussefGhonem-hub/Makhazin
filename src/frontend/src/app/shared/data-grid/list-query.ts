import type { ListDefinitionDto, ListFieldDto, ListFilter, ListRequest, ListSort } from '../../core/api/api-types';
import type { GridColumn, GridState } from './data-grid.types';

/**
 * Translates what the grid shows (GridState) into the list engine's request (`POST /api/lists/{key}/query`)
 * and back (saved filters store the request). Pure functions, unit-tested.
 *
 * Filters per field type:
 * - Text: `contains`;  Enum and Id: `eq`;  Boolean: `eq` with true/false;  Number and Money: `eq`;
 * - Date and DateTime: `from|to` → `between`, or `gte` / `lte` when one side is empty.
 */
export function buildListQuery(state: Partial<GridState>, definition: Pick<ListDefinitionDto, 'fields'> | null): ListRequest {
  const fields = new Map((definition?.fields ?? []).map((f) => [f.key, f]));
  const filters: ListFilter[] = [];
  for (const [field, raw] of Object.entries(state.filters ?? {})) {
    const value = (raw ?? '').trim();
    if (!value) continue;
    const filter = toFilter(field, value, fields.get(field));
    if (filter) filters.push(filter);
  }

  const sort: ListSort[] = [];
  if (state.groupBy) sort.push({ field: state.groupBy, desc: false });
  if (state.sortField && state.sortField !== state.groupBy) sort.push({ field: state.sortField, desc: state.sortOrder === -1 });

  const request: ListRequest = {
    page: state.page ?? 1,
    pageSize: state.pageSize ?? 25,
    includeCustomFields: false,
  };
  const search = state.search?.trim();
  if (search) request.search = search;
  if (filters.length) request.filters = filters;
  if (sort.length) request.sort = sort;
  if (state.groupBy) request.groupBy = state.groupBy;
  if ([...fields.keys()].some((k) => k.startsWith('cf.'))) request.includeCustomFields = true;
  return request;
}

function toFilter(field: string, value: string, definition: ListFieldDto | undefined): ListFilter | null {
  switch (definition?.type) {
    case 'Boolean':
      return { field, op: 'eq', value: value === 'true' };
    case 'Number':
    case 'Money': {
      const number = Number(value);
      return Number.isNaN(number) ? null : { field, op: 'eq', value: number };
    }
    case 'Date':
    case 'DateTime': {
      const [from, to] = value.split('|');
      if (from && to) return { field, op: 'between', value: from, value2: to };
      if (from) return { field, op: 'gte', value: from };
      if (to) return { field, op: 'lte', value: to };
      return null;
    }
    case 'Enum':
    case 'Id':
      return { field, op: 'eq', value };
    default:
      return { field, op: 'contains', value };
  }
}

/** The grid state a saved list request stands for (the reverse of {@link buildListQuery}). */
export function listRequestToState(request: ListRequest | null | undefined): Partial<GridState> {
  if (!request) return {};
  const filters: Record<string, string> = {};
  for (const filter of request.filters ?? []) {
    const value = filter.value === undefined || filter.value === null ? '' : String(filter.value);
    switch (filter.op) {
      case 'between':
        filters[filter.field] = `${value}|${filter.value2 ?? ''}`;
        break;
      case 'gte':
      case 'gt':
        filters[filter.field] = `${value}|`;
        break;
      case 'lte':
      case 'lt':
        filters[filter.field] = `|${value}`;
        break;
      default:
        filters[filter.field] = value;
    }
  }
  const sorts = (request.sort ?? []).filter((s) => s.field !== request.groupBy);
  return {
    search: request.search ?? '',
    filters,
    groupBy: request.groupBy ?? null,
    sortField: sorts[0]?.field ?? null,
    sortOrder: sorts[0]?.desc ? -1 : 1,
  };
}

/** Grid columns for a list definition, in the given language; `overrides` adjust single fields. */
export function columnsFromDefinition<T>(
  definition: ListDefinitionDto,
  locale: 'ar' | 'en',
  overrides: Record<string, Partial<GridColumn<T>>> = {},
): GridColumn<T>[] {
  return definition.fields.map((field) => {
    const base: GridColumn<T> = {
      field: field.key,
      headerKey: field.key,
      label: locale === 'ar' ? field.labelAr : field.labelEn,
      type: columnType(field),
      sortable: field.sortable,
      groupable: field.groupable,
      hidden: field.hidden,
      filter: field.filterable ? filterType(field) : false,
      options: field.options?.map((o) => ({ value: o.value, label: locale === 'ar' ? o.labelAr : o.labelEn })),
      mobile: 'none',
    };
    return { ...base, ...(overrides[field.key] ?? {}) };
  });
}

function columnType(field: ListFieldDto): GridColumn['type'] {
  switch (field.type) {
    case 'Number':
      return 'number';
    case 'Money':
      return 'money';
    case 'Date':
      return 'date';
    case 'DateTime':
      return 'datetime';
    case 'Boolean':
      return 'boolean';
    default:
      return 'text';
  }
}

function filterType(field: ListFieldDto): GridColumn['filter'] {
  switch (field.type) {
    case 'Enum':
      return 'select';
    case 'Boolean':
      return 'boolean';
    case 'Number':
    case 'Money':
      return 'number';
    case 'Date':
    case 'DateTime':
      return 'date';
    case 'Id':
      return false;
    default:
      return 'text';
  }
}
