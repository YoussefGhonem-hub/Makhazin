// Short names for the tax module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the tax screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

export type TaxCodeDto = S['TaxCodeDto'];
export type TaxKind = S['TaxKind'];
export type TaxRateKind = S['TaxRateKind'];
export type TaxRatePeriod = S['TaxRatePeriod'];
export type TaxDirection = S['TaxDirection'];
/** Output (sales) or input (purchases); the generated enum is nullable because a query takes it optionally. */
export type TaxSide = NonNullable<S['TaxDirection']>;
export type TaxTreatment = S['TaxTreatment'];
export type TaxDocumentKind = NonNullable<S['TaxDocumentKind']>;
export type SaveTaxCodeRequest = S['SaveTaxCodeRequest'];
export type SaveTaxRateRequest = S['SaveTaxRateRequest'];
export type TaxCategoryDto = S['TaxCategoryDto'];
export type TaxCategoryCodeInfo = S['TaxCategoryCodeInfo'];
export type SaveTaxCategoryRequest = S['SaveTaxCategoryRequest'];
export type TaxSettingsDto = S['TaxSettingsDto'];
export type SaveTaxSettingsRequest = S['SaveTaxSettingsRequest'];
export type TaxAdapterDto = S['TaxAdapterDto'];
export type PartnerTaxProfileDto = S['PartnerTaxProfileDto'];
export type PartnerTaxProfileRow = S['PartnerTaxProfileRow'];
export type SavePartnerTaxProfileRequest = S['SavePartnerTaxProfileRequest'];
export type UnitCodeDto = S['UnitCodeDto'];
export type SaveUnitCodeRequest = S['SaveUnitCodeRequest'];

export type TaxDocumentRequest = S['TaxDocumentRequest'];
export type TaxDocumentResult = S['TaxDocumentResult'];
export type TaxLineRequest = S['TaxLineRequest'];
export type TaxLineResult = S['TaxLineResult'];
export type TaxLineTaxResult = S['TaxLineTaxResult'];
export type TaxCodeTotal = S['TaxCodeTotal'];
export type TaxCodeSnapshot = S['TaxCodeSnapshot'];
export type TaxRoundingRules = S['TaxRoundingRules'];
export type TaxResolutionStep = S['TaxResolutionStep'];
export type TaxResolutionSource = S['TaxResolutionSource'];
export type TaxInvoicePreviewRequest = S['TaxInvoicePreviewRequest'];

export type EInvoiceReadinessRequest = S['EInvoiceReadinessRequest'];
export type EInvoiceReadinessResult = S['EInvoiceReadinessResult'];
export type EInvoiceIssue = S['EInvoiceIssue'];
export type EInvoiceStatus = S['EInvoiceStatus'];
export type EtaEnvironment = S['EtaEnvironment'];
export type EtaReceiptSettingsDto = S['EtaReceiptSettingsDto'];
export type SaveEtaReceiptSettingsRequest = S['SaveEtaReceiptSettingsRequest'];
export type SaveEtaCredentialsRequest = S['SaveEtaCredentialsRequest'];
export type EtaBranchReadinessDto = S['EtaBranchReadinessDto'];
export type EtaReceiptProfile = S['EtaReceiptProfile'];
export type EtaReceiptIssue = S['EtaReceiptIssue'];

export type TaxEntryInfo = S['TaxEntryInfo'];
export type VatReturnReport = S['VatReturnReport'];
export type VatReturnBox = S['VatReturnBox'];
export type VatReturnCodeRow = S['VatReturnCodeRow'];
export type VatReconciliationRow = S['VatReconciliationRow'];
export type WithholdingReport = S['WithholdingReport'];
export type WithholdingRow = S['WithholdingRow'];

// What the readiness screens read from other modules (each call is behind that module's permission).
export type UnitDto = S['UnitDto'];
export type ItemDto = S['ItemDto'];
export type EReceiptDto = S['EReceiptDto'];
export type EReceiptState = NonNullable<S['EReceiptState']>;
