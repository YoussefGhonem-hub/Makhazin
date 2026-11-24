// Short names for the tax module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the tax screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type TaxCodeDto = S['TaxCodeDto'];
export type TaxKind = S['TaxKind'];
export type TaxRateKind = S['TaxRateKind'];
export type TaxDirection = S['TaxDirection'];
export type TaxDocumentRequest = S['TaxDocumentRequest'];
export type TaxDocumentResult = S['TaxDocumentResult'];
export type TaxLineRequest = S['TaxLineRequest'];
export type TaxLineResult = S['TaxLineResult'];
export type TaxLineTaxResult = S['TaxLineTaxResult'];
export type TaxCodeTotal = S['TaxCodeTotal'];
export type TaxCodeSnapshot = S['TaxCodeSnapshot'];
export type TaxRoundingRules = S['TaxRoundingRules'];
