import type { RoleLimitDto, UserLimits } from '../../core/api/api-access.types';
import type { DigitStyle } from '../../core/api/api-types';
import { formatNumber } from '../../core/i18n/format';
import type { I18n } from '../../core/i18n/i18n.service';
import { LIMIT_KINDS, type LimitKind } from './access-rules';

/** One limit's value in words: "5%", "10,000", or "Unlimited" (null amount). */
export function limitValue(i18n: I18n, kind: string, amount: number | null, digits: DigitStyle): string {
  if (amount === null) return i18n.t('access.common.unlimited');
  const number = formatNumber(amount, i18n.locale(), digits, { maximumFractionDigits: 2 });
  return kind === 'discount' ? `${number}%` : number;
}

/** A role's limits in one line ("Discount 5% · Approval 10,000"), or "No limits set". */
export function roleLimitsText(i18n: I18n, limits: readonly RoleLimitDto[] | null | undefined, digits: DigitStyle): string {
  const rows = (limits ?? []).filter((l) => (LIMIT_KINDS as readonly string[]).includes(l.kind));
  if (!rows.length) return i18n.t('access.limits.none');
  return LIMIT_KINDS.flatMap((kind) => {
    const row = rows.find((l) => l.kind === kind);
    return row ? [i18n.t(`access.limits.short.${kind}`, { value: limitValue(i18n, kind, row.amount, digits) })] : [];
  }).join(' · ');
}

/** The API's effective `UserLimits` as `[kind, amount]` pairs, in the usual order. */
export function userLimitPairs(limits: UserLimits): [LimitKind, number | null][] {
  return [
    ['discount', limits.maxDiscountPercent],
    ['approval', limits.approvalLimit],
    ['cashPayout', limits.cashPayoutLimit],
  ];
}
