import type { ConditionDto } from '../../../core/api/api-types';
import type { I18n } from '../../../core/i18n/i18n.service';
import { formatNumber } from '../../../core/i18n/format';

const SYMBOLS: Record<ConditionDto['operator'], string> = {
  GreaterThan: '>',
  GreaterOrEqual: '≥',
  LessThan: '<',
  LessOrEqual: '≤',
  Equal: '=',
  NotEqual: '≠',
};

/** "Amount ≥ 10,000" in the current language and digits. */
export function conditionText(i18n: I18n, condition: ConditionDto, digits: 'Western' | 'ArabicIndic' = 'Western'): string {
  const fact = i18n.has(`rules.fact.${condition.fact}`) ? i18n.t(`rules.fact.${condition.fact}`) : condition.fact;
  return `${fact} ${SYMBOLS[condition.operator]} ${formatNumber(condition.value, i18n.locale(), digits, { maximumFractionDigits: 2 })}`;
}
