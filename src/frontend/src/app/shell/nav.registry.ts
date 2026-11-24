import { ACCESS_NAV } from '../features/access/access.nav';
import { ACCOUNTING_NAV } from '../features/accounting/accounting.nav';
import { INVENTORY_NAV } from '../features/inventory/inventory.nav';
import { PARTNERS_NAV } from '../features/partners/partners.nav';
import { POS_NAV } from '../features/pos/pos.nav';
import { PURCHASING_NAV } from '../features/purchasing/purchasing.nav';
import { SALES_NAV } from '../features/sales/sales.nav';
import { TAX_NAV } from '../features/tax/tax.nav';
import { TREASURY_NAV } from '../features/treasury/treasury.nav';
import { CORE_NAV } from './core.nav';
import type { NavContribution } from './nav.types';

/**
 * Every module's menu (`features/<module>/<module>.nav.ts`). The order here does not matter: groups
 * follow DESIGN §7.4 and entries their `order` (see nav.types.ts). A new module adds one line.
 */
export const NAV_CONTRIBUTIONS: readonly (readonly NavContribution[])[] = [
  CORE_NAV,
  SALES_NAV,
  PURCHASING_NAV,
  INVENTORY_NAV,
  POS_NAV,
  PARTNERS_NAV,
  ACCOUNTING_NAV,
  TREASURY_NAV,
  TAX_NAV,
  ACCESS_NAV,
];
