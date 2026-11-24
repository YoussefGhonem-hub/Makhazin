// Short names for the accounting module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the accounting screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type AccountDto = S['AccountDto'];
export type AccountType = S['AccountType'];
export type CurrencyDto = S['CurrencyDto'];
export type RateLookupDto = S['RateLookupDto'];
export type DimensionDto = S['DimensionDto'];
export type DimensionKind = S['DimensionKind'];
export type DimensionValueDto = S['DimensionValueDto'];
