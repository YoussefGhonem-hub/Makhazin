using System.Globalization;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using QRCoder;

namespace Makhazin.Modules.Tax.Application;

/// <summary>The default adapter (SPEC §10.4): nothing is sent; the company issues its e-invoices on the authority's portal, if at all.</summary>
internal sealed class ManualTaxAuthorityAdapter : ITaxAuthorityAdapter
{
    public const string ManualKey = "manual";

    public string Key => ManualKey;
    public string? Country => null;
    public bool Submits => false;

    public EInvoiceStatus InitialStatus(TaxDocumentKind kind) => EInvoiceStatus.NotRequired;

    public Task<EInvoiceSubmissionResult> SubmitAsync(EInvoiceSubmission submission, CancellationToken ct = default) =>
        Task.FromResult(new EInvoiceSubmissionResult(EInvoiceStatus.NotRequired, Message: "Manual e-invoicing: nothing is sent to the authority."));

    public Task<EInvoiceSubmissionResult> CancelAsync(EInvoiceSubmission submission, string reason, CancellationToken ct = default) =>
        Task.FromResult(new EInvoiceSubmissionResult(EInvoiceStatus.NotRequired, Message: "Manual e-invoicing: nothing is sent to the authority."));
}

internal sealed class TaxAuthorityAdapters(IEnumerable<ITaxAuthorityAdapter> adapters, TaxDbContext db, IOrganizationDirectory organization) : ITaxAuthorityAdapters
{
    public IReadOnlyList<ITaxAuthorityAdapter> All { get; } = adapters.ToList();

    public async Task<ITaxAuthorityAdapter> ForCompanyAsync(Guid companyId, CancellationToken ct = default)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var key = await db.Settings.AsNoTracking().Where(s => s.CompanyId == companyId).Select(s => s.EInvoicingAdapter).FirstOrDefaultAsync(ct)
                  ?? ManualTaxAuthorityAdapter.ManualKey;
        return All.FirstOrDefault(a => a.Key == key && (a.Country is null || a.Country == company.Country))
               ?? All.First(a => a.Key == ManualTaxAuthorityAdapter.ManualKey);
    }
}

/// <summary>QR images with QRCoder (MIT licence), kept inside the Tax module.</summary>
internal sealed class QrCoderRenderer : ITaxQrRenderer
{
    public byte[] Png(string payload, int pixelsPerModule = 4)
    {
        using var generator = new QRCodeGenerator();
        using var data = generator.CreateQrCode(payload, QRCodeGenerator.ECCLevel.M);
        return new PngByteQRCode(data).GetGraphic(Math.Clamp(pixelsPerModule, 1, 20));
    }
}

internal sealed class EInvoiceReadinessService(
    TaxDbContext db,
    TaxCompanySetup setup,
    IOrganizationDirectory organization,
    IPartnerDirectory partners,
    IUnitCodeMappings units) : IEInvoiceReadiness
{
    public async Task<EInvoiceReadinessResult> CheckAsync(EInvoiceReadinessRequest r, CancellationToken ct = default)
    {
        var seller = await organization.TaxProfileAsync(r.BranchId, ct);
        if (seller is null || seller.CompanyId != r.CompanyId)
        {
            throw ApiException.NotFound(OrganizationErrorCodes.BranchNotFound);
        }

        var company = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var settings = await setup.EnsureAsync(company, ct);
        var buyer = r.Buyer ?? await PartyAsync(partners, r.PartnerId, ct);
        var ids = r.Lines.SelectMany(l => l.TaxCodeIds).Distinct().ToList();
        var codes = (await db.Codes.AsNoTracking().Include(c => c.Rates).Where(c => ids.Contains(c.Id)).ToListAsync(ct)).ToDictionary(c => c.Id, c => c.ToInfo());
        var unitMap = await units.ForCountryAsync(company.Country, ct);
        return EInvoiceRules.Check(seller, r.Kind, buyer, r.TotalBase, settings.PersonIdThreshold, r.Lines, codes, unitMap);
    }

    public static async Task<EInvoiceParty?> PartyAsync(IPartnerDirectory partners, Guid? partnerId, CancellationToken ct)
    {
        if (partnerId is not { } id)
        {
            return null;
        }

        var p = await partners.FindAsync(id, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        return new EInvoiceParty(p.Type, p.NameAr, p.TaxNumber, p.NationalId, p.Country, p.Address);
    }
}

/// <summary>
/// The tax invoice print model (ADR 0009 §6): Egypt (ETA tax types on each tax) and Saudi Arabia (VAT categories and the Phase 1 QR
/// code), bilingual. P12 builds its sales invoice prints with it.
/// </summary>
internal sealed class TaxInvoicePrintBuilder(IOrganizationDirectory organization, IPartnerDirectory partners, ITaxQrRenderer qr) : ITaxInvoicePrint
{
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

    public async Task<PrintModel> BuildAsync(TaxInvoicePrintRequest r, CancellationToken ct = default)
    {
        var seller = await organization.TaxProfileAsync(r.BranchId, ct);
        if (seller is null || seller.CompanyId != r.CompanyId)
        {
            throw ApiException.NotFound(OrganizationErrorCodes.BranchNotFound);
        }

        if (r.Lines.Count != r.Taxes.Lines.Count)
        {
            throw ApiException.Validation("lines", TaxErrorCodes.InvalidLine);
        }

        var company = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var buyer = r.Buyer ?? await EInvoiceReadinessService.PartyAsync(partners, r.PartnerId, ct);
        var saudi = seller.Country == "SA";
        var t = r.Taxes;
        var decimals = t.Rules.CurrencyDecimals;
        var currency = t.CurrencyCode ?? company.BaseCurrency;
        string Money(decimal amount) => amount.ToString(decimals == 0 ? "#,##0" : "#,##0." + new string('0', decimals), Invariant);
        static string Both(string ar, string en) => string.Equals(ar, en, StringComparison.Ordinal) || string.IsNullOrWhiteSpace(en) ? ar : $"{ar} / {en}";

        var (titleAr, titleEn) = (r.Kind, saudi) switch
        {
            (TaxDocumentKind.SimplifiedInvoice, true) => ("فاتورة ضريبية مبسطة", "Simplified Tax Invoice"),
            (TaxDocumentKind.SimplifiedInvoice, false) => ("إيصال إلكتروني", "E-receipt"),
            (TaxDocumentKind.CreditNote, _) => ("إشعار دائن", "Credit Note"),
            (TaxDocumentKind.DebitNote, _) => ("إشعار مدين", "Debit Note"),
            _ => ("فاتورة ضريبية", "Tax Invoice"),
        };

        var issuedAt = r.IssuedAt ?? new DateTimeOffset(r.Date.ToDateTime(TimeOnly.MinValue), Offset(company.TimeZone, r.Date));
        var header = new List<PrintField>
        {
            new("seller.name", "البائع", "Seller", Both(seller.CompanyNameAr, seller.CompanyNameEn)),
            new("seller.taxNumber", saudi ? "الرقم الضريبي" : "رقم التسجيل الضريبي", saudi ? "VAT number" : "Tax registration no.", seller.RegistrationNumber),
        };
        if (!string.IsNullOrWhiteSpace(seller.CommercialRegistration))
        {
            header.Add(new PrintField("seller.commercialRegistration", "السجل التجاري", "Commercial registration", seller.CommercialRegistration));
        }

        header.Add(new PrintField("seller.address", "العنوان", "Address", Address(seller.BuildingNumber, seller.Street, seller.District, seller.City, seller.Region, seller.PostalCode)));
        if (!saudi && !string.IsNullOrWhiteSpace(seller.ActivityCode))
        {
            header.Add(new PrintField("seller.activityCode", "كود النشاط", "Activity code", seller.ActivityCode));
        }

        header.Add(new PrintField("issuedAt", "تاريخ ووقت الإصدار", "Issue date and time", issuedAt.ToString("yyyy-MM-dd HH:mm:ss", Invariant)));
        if (buyer is not null)
        {
            header.Add(new PrintField("buyer.name", "المشتري", "Buyer", buyer.Name));
            if (!string.IsNullOrWhiteSpace(buyer.TaxNumber))
            {
                header.Add(new PrintField("buyer.taxNumber", saudi ? "الرقم الضريبي للمشتري" : "رقم التسجيل الضريبي للمشتري", saudi ? "Buyer VAT number" : "Buyer tax registration no.",
                    buyer.TaxNumber));
            }

            if (!string.IsNullOrWhiteSpace(buyer.NationalId))
            {
                header.Add(new PrintField("buyer.nationalId", "رقم الهوية", "ID number", buyer.NationalId));
            }

            if (buyer.Address is { } a)
            {
                header.Add(new PrintField("buyer.address", "عنوان المشتري", "Buyer address", Address(a.BuildingNumber, a.Street, a.District, a.City, a.Governorate, a.PostalCode)));
            }
        }

        if (r.OriginalNumber is not null)
        {
            header.Add(new PrintField("originalNumber", "الفاتورة الأصلية", "Original invoice", r.OriginalNumber));
        }

        if (r.EInvoiceStatus != EInvoiceStatus.NotRequired)
        {
            header.Add(new PrintField("eInvoiceStatus", "حالة الفاتورة الإلكترونية", "E-invoice status", r.EInvoiceStatus.ToString()));
        }

        if (r.AuthorityId is not null)
        {
            header.Add(new PrintField("authorityId", "الرقم الفريد", "UUID", r.AuthorityId));
        }

        // A column per tax of the document, in calculation order.
        var codes = t.Lines.SelectMany(l => l.Taxes).Select(x => (x.Code, x.Rate)).DistinctBy(x => (x.Code.Id, x.Code.Code, x.Rate))
            .OrderBy(x => x.Code.CalculationOrder).ThenBy(x => x.Code.Code).ToList();
        string TaxKey(TaxCodeSnapshot code, decimal rate) => $"tax:{code.Code}:{rate.ToString("0.####", Invariant)}";
        var columns = new List<PrintColumn>
        {
            new("no", "#", "#", true), new("description", "الصنف", "Item"), new("code", "الكود", "Code"), new("unit", "الوحدة", "Unit"),
            new("quantity", "الكمية", "Qty", true), new("unitPrice", "سعر الوحدة", "Unit price", true), new("discount", "الخصم", "Discount", true),
            new("net", "الصافي قبل الضريبة", "Net amount", true),
        };
        columns.AddRange(codes.Select(c => new PrintColumn(TaxKey(c.Code, c.Rate), $"{c.Code.NameAr}", $"{c.Code.NameEn}", true)));
        columns.Add(new PrintColumn("total", "الإجمالي شامل الضريبة", "Total incl. tax", true));
        var rows = new List<IReadOnlyDictionary<string, string>>();
        for (var i = 0; i < t.Lines.Count; i++)
        {
            var line = t.Lines[i];
            var print = r.Lines[i];
            var row = new Dictionary<string, string>
            {
                ["no"] = (i + 1).ToString(Invariant), ["description"] = print.Description, ["code"] = print.ItemCode ?? "", ["unit"] = print.UnitCode ?? "",
                ["quantity"] = line.Quantity.ToString("0.###", Invariant), ["unitPrice"] = line.UnitPrice.ToString("#,##0.00###", Invariant),
                ["discount"] = Money(line.Discount), ["net"] = Money(line.Net), ["total"] = Money(line.Total),
            };
            foreach (var tax in line.Taxes)
            {
                row[TaxKey(tax.Code, tax.Rate)] = Money(tax.Amount);
            }

            rows.Add(row);
        }

        var totals = new List<PrintField>();
        if (t.DiscountTotal != 0)
        {
            totals.Add(new PrintField("salesTotal", "الإجمالي قبل الخصم", "Total before discount", Money(t.SalesTotal)));
            totals.Add(new PrintField("discount", "الخصم", "Discount", Money(t.DiscountTotal)));
        }

        totals.Add(new PrintField("net", "الإجمالي غير شامل الضريبة", "Total excluding tax", Money(t.NetTotal)));
        foreach (var tax in t.Taxes.Where(x => !x.IsWithholding))
        {
            totals.Add(new PrintField(TaxKey(tax.Code, tax.Rate), tax.Code.NameAr, tax.Code.NameEn, Money(tax.Amount)));
        }

        totals.Add(new PrintField("taxTotal", "إجمالي الضريبة", "Total tax", Money(t.TaxTotal)));
        if (t.ItemsDiscountTotal + t.ExtraDiscount != 0)
        {
            totals.Add(new PrintField("afterTaxDiscount", "خصم بعد الضريبة", "Discount after tax", Money(t.ItemsDiscountTotal + t.ExtraDiscount)));
        }

        if (t.RoundingAdjustment != 0)
        {
            totals.Add(new PrintField("rounding", "فرق التقريب", "Rounding", Money(t.RoundingAdjustment)));
        }

        totals.Add(new PrintField("total", "الإجمالي شامل الضريبة", "Total including tax", $"{Money(t.Total)} {currency}"));
        if (t.WithholdingTotal != 0)
        {
            foreach (var wht in t.Taxes.Where(x => x.IsWithholding))
            {
                totals.Add(new PrintField(TaxKey(wht.Code, wht.Rate), wht.Code.NameAr, wht.Code.NameEn, "-" + Money(wht.Amount)));
            }

            totals.Add(new PrintField("payable", "الصافي المستحق", "Amount payable", $"{Money(t.Payable)} {currency}"));
        }

        var tables = new List<PrintTable>();
        if (saudi)
        {
            tables.Add(new PrintTable("ملخص الضريبة حسب الفئة", "VAT breakdown by category",
            [
                new("category", "الفئة", "Category"), new("rate", "النسبة", "Rate", true), new("reason", "سبب الإعفاء", "Exemption reason"),
                new("taxable", "المبلغ الخاضع", "Taxable amount", true), new("tax", "الضريبة", "VAT", true),
            ],
            t.Categories.Select(c => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["category"] = c.Category, ["rate"] = c.Rate.ToString("0.##", Invariant) + "%", ["reason"] = c.ExemptionReasonCode ?? "",
                ["taxable"] = Money(c.TaxableAmount), ["tax"] = Money(c.TaxAmount),
            }).ToList()));
        }
        else
        {
            tables.Add(new PrintTable("ملخص الضرائب", "Tax summary",
            [
                new("code", "الضريبة", "Tax"), new("type", "النوع في المنظومة", "ETA type"), new("rate", "النسبة", "Rate", true),
                new("base", "الوعاء", "Base", true), new("tax", "المبلغ", "Amount", true),
            ],
            t.Taxes.Select(c => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["code"] = Both(c.Code.NameAr, c.Code.NameEn), ["type"] = $"{c.Code.AuthorityTaxType} {c.Code.AuthoritySubtype}".Trim(),
                ["rate"] = c.Code.RateKind == TaxRateKind.Percent ? c.Rate.ToString("0.##", Invariant) + "%" : Money(c.Rate),
                ["base"] = Money(c.Base), ["tax"] = (c.IsWithholding ? "-" : "") + Money(c.Amount),
            }).ToList()));
        }

        byte[]? qrPng = null;
        if (saudi && seller.RegistrationNumber is { Length: > 0 } vat)
        {
            var payload = ZatcaQr.Build(seller.CompanyNameAr, vat, issuedAt, t.AuthorityTotal, t.TaxTotal);
            qrPng = qr.Png(payload);
        }

        var notes = r.Notes;
        if (r.Kind == TaxDocumentKind.SimplifiedInvoice && saudi)
        {
            notes = string.Join("\n", new[] { "المبلغ شامل ضريبة القيمة المضافة | Amount includes VAT", r.Notes }.Where(n => !string.IsNullOrWhiteSpace(n)));
        }

        return new PrintModel(titleAr, titleEn, r.Number, r.Date, r.CompanyId, r.BranchId, currency, header, columns, rows, totals, t.Payable, notes, r.Status,
            tables, qrPng);
    }

    private static string Address(params string?[] parts) => string.Join("، ", parts.Where(p => !string.IsNullOrWhiteSpace(p)));

    private static TimeSpan Offset(string timeZone, DateOnly date)
    {
        try
        {
            return TimeZoneInfo.FindSystemTimeZoneById(timeZone).GetUtcOffset(date.ToDateTime(TimeOnly.MinValue));
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return TimeSpan.Zero;
        }
    }
}
