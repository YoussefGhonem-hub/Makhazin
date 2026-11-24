// Short names for the inventory module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the inventory screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type ItemDto = S['ItemDto'];
export type ItemType = S['ItemType'];
export type ItemTracking = S['ItemTracking'];
export type ItemUnitDto = S['ItemUnitDto'];
export type ItemUnitInfo = S['ItemUnitInfo'];
export type ItemBarcodeDto = S['ItemBarcodeDto'];
export type ItemLookupDto = S['ItemLookupDto'];
export type ScaleBarcodeReading = S['ScaleBarcodeReading'];
export type WarehouseDto = S['WarehouseDto'];
export type LocationInfo = S['LocationInfo'];
export type LocationKind = S['LocationKind'];
