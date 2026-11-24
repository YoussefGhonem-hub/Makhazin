// Short names for the treasury module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the treasury screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type TreasuryAccountDto = S['TreasuryAccountDto'];
export type TreasuryAccountKind = S['TreasuryAccountKind'];
