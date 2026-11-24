// Short names for the sales module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the sales screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type RepDto = S['RepDto'];
export type CommissionBasis = S['CommissionBasis'];
