using System.Globalization;
using System.Text;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Tax.Contracts;

// ------------------------------------------------------------------------------------------------
// E-invoicing readiness (SPEC §10.2–§10.4, ADR 0009 §6). P8 holds every field e-invoicing needs and checks them; sending to
// the ETA and to ZATCA comes with P44/P45 behind ITaxAuthorityAdapter. P8 ships the "manual / none" adapter only.
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The e-invoice status of a sales document (SPEC §10.4: لم تُرسل ← مُرسلة ← مقبولة أو مرفوضة ← ملغاة). P12 puts it on invoices and
/// credit notes, P13 on receipts. An accepted document never changes: it is corrected by a credit note.
/// </summary>
public enum EInvoiceStatus
{
    /// <summary>Nothing to send: the company issues its e-invoices elsewhere (the "manual" adapter), or the document is not an e-invoice.</summary>
    NotRequired,

    /// <summary>Waiting to be sent (the outbox event is written on posting).</summary>
    Pending,

    Submitted,
    Accepted,

    /// <summary>Refused by the authority, with its reason; fix and send again.</summary>
    Rejected,

    Cancelled,
}

/// <summary>The item code schemes of the ETA (GS1 for registered barcodes, EGS for the taxpayer's own codes).</summary>
public enum ItemCodeType
{
    GS1,
    EGS,
}

/// <summary>An item's e-invoice code, which P9 stores on the item.</summary>
public sealed record ItemTaxCode(ItemCodeType Type, string Code);

/// <summary>GS1 and EGS code checks for P9 (the item fields) and the readiness check.</summary>
public static class ItemCodes
{
    /// <summary>A GTIN-8, -12, -13 or -14 with a valid check digit.</summary>
    public static bool IsValidGs1(string? code)
    {
        if (string.IsNullOrWhiteSpace(code) || code.Length is not (8 or 12 or 13 or 14) || !code.All(char.IsAsciiDigit))
        {
            return false;
        }

        var sum = 0;
        for (var i = code.Length - 2; i >= 0; i--)
        {
            var digit = code[i] - '0';
            // From the right, excluding the check digit: weights 3, 1, 3, 1...
            sum += (code.Length - 2 - i) % 2 == 0 ? digit * 3 : digit;
        }

        return (10 - sum % 10) % 10 == code[^1] - '0';
    }

    /// <summary>The EGS code of an internal code: <c>EG-{taxpayer registration number}-{internal code}</c> (ETA "Create EGS code usage").</summary>
    public static string Egs(string taxRegistrationNumber, string internalCode) => $"EG-{taxRegistrationNumber.Trim()}-{internalCode.Trim()}";

    /// <summary>An EGS code: <c>EG-</c>, the registration number (9 digits; it must be <paramref name="taxRegistrationNumber"/> when given), then the internal code.</summary>
    public static bool IsValidEgs(string? code, string? taxRegistrationNumber = null)
    {
        if (string.IsNullOrWhiteSpace(code) || !code.StartsWith("EG-", StringComparison.Ordinal))
        {
            return false;
        }

        var parts = code.Split('-', 3);
        if (parts.Length != 3 || parts[1].Length != 9 || !parts[1].All(char.IsAsciiDigit) || parts[2].Length is 0 or > 100)
        {
            return false;
        }

        return taxRegistrationNumber is null || parts[1] == taxRegistrationNumber.Trim();
    }

    public static bool IsValid(ItemCodeType type, string? code, string? taxRegistrationNumber = null) =>
        type == ItemCodeType.GS1 ? IsValidGs1(code) : IsValidEgs(code, taxRegistrationNumber);
}

/// <summary>Maps a Makhazin unit code (P9 units) to the authority's unit code of a country (ETA unit types; UN/ECE Rec 20 for ZATCA).</summary>
public interface IUnitCodeMappings
{
    Task<string?> AuthorityCodeAsync(string country, string unitCode, CancellationToken ct = default);

    Task<IReadOnlyDictionary<string, string>> ForCountryAsync(string country, CancellationToken ct = default);
}

/// <summary>A buyer as the e-invoice carries it; built from the partner when not given.</summary>
public sealed record EInvoiceParty(
    PartnerType Type,
    string? Name,
    string? TaxNumber,
    string? NationalId,
    string Country,
    PartnerAddressInfo? Address);

public sealed record EInvoiceReadinessLine(
    string? Description,
    decimal Quantity,
    decimal UnitPrice,
    IReadOnlyList<Guid> TaxCodeIds,
    ItemCodeType? ItemCodeType = null,
    string? ItemCode = null,
    string? UnitCode = null);

public sealed record EInvoiceReadinessRequest
{
    public required Guid CompanyId { get; init; }
    public required Guid BranchId { get; init; }
    public TaxDocumentKind Kind { get; init; } = TaxDocumentKind.Invoice;
    public Guid? PartnerId { get; init; }

    /// <summary>Overrides the partner's data (a walk-in buyer, or a document's own snapshot).</summary>
    public EInvoiceParty? Buyer { get; init; }

    /// <summary>The document total in base currency: an Egyptian person buyer needs a national ID from the company's threshold.</summary>
    public decimal TotalBase { get; init; }

    public required IReadOnlyList<EInvoiceReadinessLine> Lines { get; init; }
}

/// <summary>A missing or invalid field, by its path (<c>branch.activityCode</c>, <c>buyer.taxNumber</c>, <c>lines[2].itemCode</c>).</summary>
public sealed record EInvoiceIssue(string Field, string Code, string MessageAr, string MessageEn);

/// <param name="Authority"><c>ETA</c>, <c>ZATCA</c> or <c>none</c>.</param>
/// <param name="Required">The country mandates e-invoicing (Egypt and Saudi Arabia).</param>
/// <param name="InvoiceType">ZATCA: <c>standard</c> (B2B tax invoice) or <c>simplified</c>; ETA: the document type code (I, C, D).</param>
public sealed record EInvoiceReadinessResult(string Country, string Authority, bool Required, bool Ready, string? InvoiceType, IReadOnlyList<EInvoiceIssue> Missing);

/// <summary>Tells P12 and P13 which mandatory e-invoice fields a document misses for its country, before it is posted or sent. Nothing is sent.</summary>
public interface IEInvoiceReadiness
{
    Task<EInvoiceReadinessResult> CheckAsync(EInvoiceReadinessRequest request, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// The country adapters (SPEC §10.4): one service per country behind one interface, so a new country never changes Sales.
// ------------------------------------------------------------------------------------------------

public sealed record EInvoiceSubmission(
    Guid CompanyId,
    Guid BranchId,
    string SourceType,
    Guid SourceId,
    string Number,
    TaxDocumentKind Kind,
    TaxDocumentResult Taxes);

/// <param name="AuthorityId">The authority's id of the document (ETA UUID, ZATCA UUID).</param>
/// <param name="RawResponse">The authority's full reply, kept with the document (SPEC §10.4).</param>
public sealed record EInvoiceSubmissionResult(EInvoiceStatus Status, string? AuthorityId = null, string? QrPayload = null, string? Message = null,
    string? RawResponse = null);

/// <summary>
/// An e-invoicing authority. P44 (ETA) and P45 (ZATCA) add their implementations; until then every company uses the
/// <c>manual</c> adapter: documents are <see cref="EInvoiceStatus.NotRequired"/> and nothing leaves the system.
/// </summary>
public interface ITaxAuthorityAdapter
{
    /// <summary><c>manual</c>, later <c>eta</c> and <c>zatca</c>.</summary>
    string Key { get; }

    /// <summary>The country it serves; null for any country.</summary>
    string? Country { get; }

    /// <summary>Whether it sends documents to the authority (false for <c>manual</c>).</summary>
    bool Submits { get; }

    /// <summary>The status a new posted document of <paramref name="kind"/> starts with.</summary>
    EInvoiceStatus InitialStatus(TaxDocumentKind kind);

    Task<EInvoiceSubmissionResult> SubmitAsync(EInvoiceSubmission submission, CancellationToken ct = default);

    Task<EInvoiceSubmissionResult> CancelAsync(EInvoiceSubmission submission, string reason, CancellationToken ct = default);
}

/// <summary>Picks a company's adapter: the one its tax settings name for its country, else <c>manual</c>.</summary>
public interface ITaxAuthorityAdapters
{
    IReadOnlyList<ITaxAuthorityAdapter> All { get; }

    Task<ITaxAuthorityAdapter> ForCompanyAsync(Guid companyId, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// ZATCA Phase 1 (local generation): the QR code of printed invoices.
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The Phase 1 QR payload (ZATCA E-invoicing Detailed Technical Guidelines §6, Implementation Resolution Annex 1): tags 1–5 (seller
/// name, VAT registration number, timestamp, invoice total with VAT, VAT total) as TLV (tag and length one byte each, the value its
/// UTF-8 bytes), then Base64.
/// </summary>
public static class ZatcaQr
{
    public static string Timestamp(DateTimeOffset issuedAt) => issuedAt.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    public static string Amount(decimal amount) => amount.ToString("0.00", CultureInfo.InvariantCulture);

    /// <summary>The Base64 payload. Fails with <c>TAX_QR_FIELD_TOO_LONG</c> when a value is over 255 UTF-8 bytes.</summary>
    public static string Build(string sellerName, string vatNumber, string timestamp, string totalWithVat, string vatTotal)
    {
        using var buffer = new MemoryStream();
        var tag = (byte)1;
        foreach (var value in new[] { sellerName, vatNumber, timestamp, totalWithVat, vatTotal })
        {
            var bytes = Encoding.UTF8.GetBytes(value);
            if (bytes.Length > 255)
            {
                throw ApiException.BadRequest(TaxErrorCodes.QrFieldTooLong, details: new { tag });
            }

            buffer.WriteByte(tag++);
            buffer.WriteByte((byte)bytes.Length);
            buffer.Write(bytes);
        }

        return Convert.ToBase64String(buffer.ToArray());
    }

    public static string Build(string sellerName, string vatNumber, DateTimeOffset issuedAt, decimal totalWithVat, decimal vatTotal) =>
        Build(sellerName, vatNumber, Timestamp(issuedAt), Amount(totalWithVat), Amount(vatTotal));

    /// <summary>The tags of a payload (Phase 2 payloads carry tags 6–9 too).</summary>
    public static IReadOnlyDictionary<int, string> Decode(string base64)
    {
        var bytes = Convert.FromBase64String(base64);
        var result = new Dictionary<int, string>();
        for (var i = 0; i + 1 < bytes.Length;)
        {
            int tag = bytes[i], length = bytes[i + 1];
            if (i + 2 + length > bytes.Length)
            {
                throw new FormatException("The QR payload is truncated.");
            }

            result[tag] = tag <= 5 ? Encoding.UTF8.GetString(bytes, i + 2, length) : Convert.ToBase64String(bytes, i + 2, length);
            i += 2 + length;
        }

        return result;
    }
}

/// <summary>Renders a QR code as a PNG for the print layer. The QR library stays inside the Tax module.</summary>
public interface ITaxQrRenderer
{
    byte[] Png(string payload, int pixelsPerModule = 4);
}

// ------------------------------------------------------------------------------------------------
// The tax invoice print model (Egypt and Saudi Arabia). P12 registers its IPrintModelProvider for sales invoices with it.
// ------------------------------------------------------------------------------------------------

public sealed record TaxInvoicePrintLine(string Description, string? ItemCode = null, string? UnitCode = null);

public sealed record TaxInvoicePrintRequest
{
    public required Guid CompanyId { get; init; }
    public required Guid BranchId { get; init; }
    public required string Number { get; init; }
    public required DateOnly Date { get; init; }

    /// <summary>The issue time (ZATCA prints it and puts it in the QR); null means midnight of <see cref="Date"/> in the company's zone.</summary>
    public DateTimeOffset? IssuedAt { get; init; }

    public TaxDocumentKind Kind { get; init; } = TaxDocumentKind.Invoice;
    public Guid? PartnerId { get; init; }
    public EInvoiceParty? Buyer { get; init; }

    /// <summary>One per line of <see cref="Taxes"/>, in the same order.</summary>
    public required IReadOnlyList<TaxInvoicePrintLine> Lines { get; init; }

    public required TaxDocumentResult Taxes { get; init; }

    /// <summary>The invoice a credit or debit note corrects.</summary>
    public string? OriginalNumber { get; init; }

    public string? Notes { get; init; }
    public string Status { get; init; } = "Posted";
    public EInvoiceStatus EInvoiceStatus { get; init; } = EInvoiceStatus.NotRequired;
    public string? AuthorityId { get; init; }
}

/// <summary>
/// Builds the print model of a tax invoice for the company's country: bilingual titles, seller and buyer tax numbers, a column per
/// tax, the totals per tax and per VAT category, the amount in words, and the Phase 1 QR code for Saudi Arabia. Render it with
/// <c>IPrintRenderer</c> and the <see cref="PrintableKey"/> templates (or P12's own).
/// </summary>
public interface ITaxInvoicePrint
{
    public const string PrintableKey = "tax.invoice";

    Task<PrintModel> BuildAsync(TaxInvoicePrintRequest request, CancellationToken ct = default);
}
