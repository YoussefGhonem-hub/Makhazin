import { firstEnabled, matchesSearch, moveIndex, normalizeSearch, SelectOption } from './options';

const options: SelectOption<number>[] = [
  { value: 1, label: 'One', disabled: true },
  { value: 2, label: 'Two' },
  { value: 3, label: 'Three' },
  { value: 4, label: 'Four', disabled: true },
  { value: 5, label: 'Five' },
  { value: 6, label: 'Six', disabled: true },
];

describe('option helpers', () => {
  it('finds the first and last enabled options', () => {
    expect(firstEnabled(options, 'first')).toBe(1);
    expect(firstEnabled(options, 'last')).toBe(4);
    expect(firstEnabled([], 'first')).toBe(-1);
    expect(firstEnabled([{ value: 1, label: 'x', disabled: true }], 'last')).toBe(-1);
  });

  it('moves over disabled options and stops at the ends (no wrapping)', () => {
    expect(moveIndex(options, 1, 1)).toBe(2);
    expect(moveIndex(options, 2, 1)).toBe(4);
    expect(moveIndex(options, 4, 1)).toBe(4);
    expect(moveIndex(options, 4, -1)).toBe(2);
    expect(moveIndex(options, 1, -1)).toBe(1);
    expect(moveIndex(options, 1, 8)).toBe(4);
    expect(moveIndex(options, 4, -8)).toBe(1);
  });

  it('starts from the first or last enabled option when nothing is active', () => {
    expect(moveIndex(options, -1, 1)).toBe(1);
    expect(moveIndex(options, -1, -1)).toBe(4);
    expect(moveIndex([], -1, 1)).toBe(-1);
  });

  it('folds case, accents and Arabic letter forms when searching', () => {
    expect(normalizeSearch('  Café ')).toBe('cafe');
    expect(normalizeSearch('أحمد')).toBe('احمد');
    expect(normalizeSearch('مَدْرَسَة')).toBe('مدرسه');
    expect(normalizeSearch('مستشفى')).toBe('مستشفي');
    expect(matchesSearch({ value: 1, label: 'إسكندرية' }, 'اسكندريه')).toBe(true);
    expect(matchesSearch({ value: 1, label: 'Cairo', hint: 'C-1001' }, 'c-10')).toBe(true);
    expect(matchesSearch({ value: 1, label: 'Cairo' }, 'giza')).toBe(false);
    expect(matchesSearch({ value: 1, label: 'Cairo' }, '')).toBe(true);
  });
});
