// Short names for the partners module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the partners screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type PartnerDto = S['PartnerDto'];
export type PartnerLookupItem = S['PartnerLookupItem'];
export type PartnerRole = S['PartnerRole'];
export type PartnerType = S['PartnerType'];
