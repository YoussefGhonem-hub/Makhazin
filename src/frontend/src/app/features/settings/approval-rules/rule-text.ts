import type { ConditionDto } from '../../../core/api/api-types';
import type { I18n } from '../../../core/i18n/i18n.service';
import { formatNumber } from '../../../core/i18n/format';
import { FLAG_FACTS } from './rule-draft';

const SYMBOLS: Record<ConditionDto['operator'], string> = {
  GreaterThan: '>',
  GreaterOrEqual: '≥',
  LessThan: '<',
  LessOrEqual: '≤',
  Equal: '=',
  NotEqual: '≠',
};

/** A fact's name: the core wording (`rules.fact.amount`), the access additions (`access.rules.fact.creditExceeded`), or the key. */
export function factLabel(i18n: I18n, fact: string): string {
  if (i18n.has(`rules.fact.${fact}`)) return i18n.t(`rules.fact.${fact}`);
  if (i18n.has(`access.rules.fact.${fact}`)) return i18n.t(`access.rules.fact.${fact}`);
  return fact;
}

/** "Amount ≥ 10,000" in the current language and digits; a raised exception ("Credit limit exceeded") reads as itself. */
export function conditionText(i18n: I18n, condition: ConditionDto, digits: 'Western' | 'ArabicIndic' = 'Western'): string {
  const fact = factLabel(i18n, condition.fact);
  if (FLAG_FACTS.includes(condition.fact) && condition.operator === 'GreaterThan' && condition.value === 0) return fact;
  return `${fact} ${SYMBOLS[condition.operator]} ${formatNumber(condition.value, i18n.locale(), digits, { maximumFractionDigits: 2 })}`;
}
