import type { ListDefinitionDto, ListFieldDto } from '../../core/api/api-types';
import { buildListQuery, columnsFromDefinition, listRequestToState } from './list-query';

const field = (key: string, type: ListFieldDto['type'], extra: Partial<ListFieldDto> = {}): ListFieldDto => ({
  key,
  labelAr: `ع ${key}`,
  labelEn: `E ${key}`,
  type,
  filterable: true,
  sortable: true,
  groupable: false,
  searchable: false,
  hidden: false,
  options: null,
  isCustom: false,
  ...extra,
});

const definition: ListDefinitionDto = {
  key: 'samples.requests',
  customFieldEntityType: null,
  defaultSort: 'number',
  canExport: true,
  fields: [
    field('number', 'Text', { searchable: true }),
    field('status', 'Enum', { groupable: true, options: [{ value: 'Draft', labelAr: 'مسودة', labelEn: 'Draft' }] }),
    field('branchId', 'Id', { hidden: true }),
    field('isActive', 'Boolean'),
    field('totalAmount', 'Money'),
    field('lines', 'Number', { filterable: false }),
    field('documentDate', 'Date'),
    field('createdAt', 'DateTime'),
  ],
};

describe('list engine query (buildListQuery)', () => {
  it('turns each field type into its filter', () => {
    const request = buildListQuery(
      {
        filters: {
          number: ' SR-1 ',
          status: 'Draft',
          branchId: 'b1',
          isActive: 'false',
          totalAmount: '12.5',
          documentDate: '2026-11-01|2026-11-30',
          createdAt: '2026-11-01|',
          lines: '',
        },
      },
      definition,
    );
    expect(request.filters).toEqual([
      { field: 'number', op: 'contains', value: 'SR-1' },
      { field: 'status', op: 'eq', value: 'Draft' },
      { field: 'branchId', op: 'eq', value: 'b1' },
      { field: 'isActive', op: 'eq', value: false },
      { field: 'totalAmount', op: 'eq', value: 12.5 },
      { field: 'documentDate', op: 'between', value: '2026-11-01', value2: '2026-11-30' },
      { field: 'createdAt', op: 'gte', value: '2026-11-01' },
    ]);
  });

  it('uses lte for an open start, and skips numbers that are not numbers', () => {
    const request = buildListQuery({ filters: { documentDate: '|2026-11-30', totalAmount: 'abc' } }, definition);
    expect(request.filters).toEqual([{ field: 'documentDate', op: 'lte', value: '2026-11-30' }]);
  });

  it('sorts by the group first, then by the chosen column', () => {
    expect(buildListQuery({ groupBy: 'status', sortField: 'totalAmount', sortOrder: -1 }, definition).sort).toEqual([
      { field: 'status', desc: false },
      { field: 'totalAmount', desc: true },
    ]);
    expect(buildListQuery({ groupBy: 'status', sortField: 'status', sortOrder: -1 }, definition).sort).toEqual([{ field: 'status', desc: false }]);
  });

  it('carries page, size, search and grouping, and leaves out what is empty', () => {
    const request = buildListQuery({ page: 3, pageSize: 50, search: '  nile ', groupBy: 'status' }, definition);
    expect(request).toMatchObject({ page: 3, pageSize: 50, search: 'nile', groupBy: 'status', includeCustomFields: false });
    const plain = buildListQuery({}, null);
    expect(plain).toEqual({ page: 1, pageSize: 25, includeCustomFields: false });
  });

  it('asks for custom fields when the list has any (cf.<key>)', () => {
    const withCustom = { ...definition, fields: [...definition.fields, field('cf.color', 'Text', { isCustom: true })] };
    expect(buildListQuery({}, withCustom).includeCustomFields).toBe(true);
  });
});

describe('saved list requests back to the grid (listRequestToState)', () => {
  it('round-trips filters, search, grouping and sort', () => {
    const state = {
      search: 'nile',
      filters: { number: 'SR', status: 'Draft', isActive: 'true', documentDate: '2026-11-01|2026-11-30', createdAt: '|2026-11-30' },
      groupBy: 'status',
      sortField: 'totalAmount',
      sortOrder: -1 as const,
    };
    const back = listRequestToState(buildListQuery(state, definition));
    expect(back).toEqual(state);
  });

  it('gives an empty state for nothing', () => {
    expect(listRequestToState(null)).toEqual({});
  });
});

describe('grid columns from a list definition (columnsFromDefinition)', () => {
  it('maps types, filters, labels and options in the given language', () => {
    const columns = columnsFromDefinition(definition, 'ar', { number: { mobile: 'title', ltr: true } });
    const byField = Object.fromEntries(columns.map((c) => [c.field, c]));
    expect(byField['number']).toMatchObject({ label: 'ع number', type: 'text', filter: 'text', mobile: 'title', ltr: true });
    expect(byField['status']).toMatchObject({ filter: 'select', groupable: true, options: [{ value: 'Draft', label: 'مسودة' }] });
    expect(byField['branchId']).toMatchObject({ hidden: true, filter: false });
    expect(byField['isActive']).toMatchObject({ type: 'boolean', filter: 'boolean' });
    expect(byField['totalAmount']).toMatchObject({ type: 'money', filter: 'number' });
    expect(byField['lines']).toMatchObject({ type: 'number', filter: false });
    expect(byField['documentDate']).toMatchObject({ type: 'date', filter: 'date' });
    expect(byField['createdAt']).toMatchObject({ type: 'datetime', filter: 'date' });
    expect(columnsFromDefinition(definition, 'en')[1].options).toEqual([{ value: 'Draft', label: 'Draft' }]);
  });
});
