using System.Globalization;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Domain;
using Makhazin.Modules.Workspace.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QuestPDF.Drawing;
using QuestPDF.Fluent;
using QuestPDF.Helpers;
using QuestPDF.Infrastructure;
using PdfDocument = QuestPDF.Fluent.Document;

namespace Makhazin.Modules.Workspace.Application;

/// <summary>Fonts of printed documents: Noto Sans Arabic (as in Doctory's PDFs), with Alexandria for Latin.</summary>
public static class PdfFonts
{
    public static readonly string[] Families = ["Noto Sans Arabic", "Alexandria"];
    private static int _registered;

    /// <summary>Registers the bundled fonts and the QuestPDF licence once per process (ADR 0005).</summary>
    public static void EnsureRegistered()
    {
        if (Interlocked.Exchange(ref _registered, 1) == 1)
        {
            return;
        }

        QuestPDF.Settings.License = LicenseType.Community;
        QuestPDF.Settings.UseSystemFonts = false;
        var assembly = typeof(PdfFonts).Assembly;
        foreach (var name in assembly.GetManifestResourceNames().Where(n => n.EndsWith(".ttf", StringComparison.OrdinalIgnoreCase)))
        {
            using var stream = assembly.GetManifestResourceStream(name)!;
            FontManager.RegisterFontFromStream(stream);
        }
    }
}

public sealed record PrintTemplateDto(Guid Id, string DocumentTypeKey, string Name, PrintLanguage Language, PaperSize Paper, bool IsDefault, Guid? CompanyId,
    PrintTemplateOptions Options, string RowVersion);

/// <summary>
/// Turns a document into a PDF with a print template (SPEC §4.4): logo, chosen fields and columns,
/// Arabic, English or both, A4/A5 or 80mm thermal, amount in words, custom fields and footer.
/// </summary>
public sealed class PrintService(
    WorkspaceDbContext db,
    IEnumerable<IPrintModelProvider> providers,
    IEnumerable<DocumentTypeDefinition> documentTypes,
    IEnumerable<PrintableDefinition> printables,
    IOrganizationDirectory organization,
    ICustomFields customFields,
    IFileStorage files,
    IPermissionChecker permissions,
    IFeatureChecker features) : IPrintRenderer
{
    public DocumentTypeDefinition Type(string typeKey) =>
        documentTypes.FirstOrDefault(t => t.Key == typeKey) ?? throw ApiException.NotFound(CoreErrorCodes.UnknownDocumentType);

    /// <summary>Templates exist for document types and for the other printables (statements).</summary>
    public void EnsureTemplateKey(string key)
    {
        if (printables.All(p => p.Key != key))
        {
            Type(key);
        }
    }

    public async Task<ExportedFile> RenderAsync(string printableKey, PrintModel model, Guid? templateId = null, CancellationToken ct = default)
    {
        EnsureTemplateKey(printableKey);
        var template = await ChooseAsync(printableKey, model.CompanyId, templateId, ct);
        var company = await organization.FindCompanyAsync(model.CompanyId, ct);
        var branch = model.BranchId == Guid.Empty ? null : await organization.FindBranchAsync(model.BranchId, ct);
        var logo = template.Options.ShowLogo && company is not null ? await LogoAsync(model.CompanyId, ct) : null;
        var pdf = Render(template, model, company, branch, logo, []);
        return new ExportedFile(pdf, "application/pdf", $"{model.Number}.pdf");
    }

    /// <summary>The print permission of the document type, and its module switched on.</summary>
    public async Task DemandPrintAsync(string typeKey, CancellationToken ct)
    {
        var type = Type(typeKey);
        if (!await features.IsEnabledAsync(type.ModuleKey, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await permissions.DemandAsync(Permissions.Key(type.PermissionResource, PermissionAction.Print), ct);
    }

    public async Task<(byte[] Pdf, string FileName)> RenderAsync(string typeKey, Guid documentId, Guid? templateId, CancellationToken ct)
    {
        var provider = providers.FirstOrDefault(p => p.DocumentTypeKey == typeKey) ?? throw ApiException.NotFound("NOT_PRINTABLE");
        var model = await provider.BuildAsync(documentId, ct);
        var template = await ChooseAsync(typeKey, model.CompanyId, templateId, ct);
        var company = await organization.FindCompanyAsync(model.CompanyId, ct);
        var branch = await organization.FindBranchAsync(model.BranchId, ct);
        byte[]? logo = null;
        if (template.Options.ShowLogo && company is not null)
        {
            logo = await LogoAsync(model.CompanyId, ct);
        }

        var custom = template.Options.ShowCustomFields
            ? await CustomFieldsAsync(typeKey, documentId, ct)
            : [];
        var pdf = Render(template, model, company, branch, logo, custom);
        return (pdf, $"{model.Number}.pdf");
    }

    internal async Task<PrintTemplate> ChooseAsync(string typeKey, Guid companyId, Guid? templateId, CancellationToken ct)
    {
        if (templateId is { } id)
        {
            return await db.PrintTemplates.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id && t.DocumentTypeKey == typeKey, ct) ?? throw ApiException.NotFound();
        }

        var candidates = await db.PrintTemplates.AsNoTracking().Where(t => t.DocumentTypeKey == typeKey && (t.CompanyId == null || t.CompanyId == companyId)).ToListAsync(ct);
        return candidates.OrderByDescending(t => t.CompanyId is not null).ThenByDescending(t => t.IsDefault).ThenBy(t => t.CreatedAt).FirstOrDefault()
               ?? new PrintTemplate { DocumentTypeKey = typeKey, Name = "Default", Language = PrintLanguage.Bilingual, Paper = PaperSize.A4 };
    }

    private async Task<byte[]?> LogoAsync(Guid companyId, CancellationToken ct)
    {
        // The logo key is kept by the Organization module; it is read through the company directory's file.
        var key = await organization.LogoKeyAsync(companyId, ct);
        if (key is null)
        {
            return null;
        }

        await using var stream = await files.OpenReadAsync(key, ct);
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }

    private async Task<IReadOnlyList<(string Ar, string En, string Value)>> CustomFieldsAsync(string typeKey, Guid id, CancellationToken ct)
    {
        var definitions = (await customFields.DefinitionsAsync(typeKey, ct)).Where(d => d.ShowInPrint).ToList();
        if (definitions.Count == 0)
        {
            return [];
        }

        var values = await customFields.GetAsync(typeKey, id, ct);
        return definitions.Where(d => values.ContainsKey(d.Key))
            .Select(d => (d.LabelAr, d.LabelEn, d.Type == CustomFieldType.Select
                ? d.Options.FirstOrDefault(o => o.Value == values[d.Key]?.ToString()) is { } o ? $"{o.LabelAr} / {o.LabelEn}" : values[d.Key]?.ToString() ?? ""
                : Convert.ToString(values[d.Key], CultureInfo.InvariantCulture) ?? ""))
            .ToList();
    }

    internal static byte[] Render(PrintTemplate template, PrintModel model, CompanyInfo? company, BranchInfo? branch, byte[]? logo,
        IReadOnlyList<(string Ar, string En, string Value)> custom)
    {
        PdfFonts.EnsureRegistered();
        var o = template.Options;
        var arabic = template.Language != PrintLanguage.English;
        var thermal = template.Paper == PaperSize.Thermal80;

        string Label(string ar, string en) => template.Language switch
        {
            PrintLanguage.Arabic => ar,
            PrintLanguage.English => en,
            _ => $"{ar} / {en}",
        };

        var header = o.HeaderFields.Count == 0 ? model.Header : o.HeaderFields.Select(k => model.Header.FirstOrDefault(h => h.Key == k)).Where(h => h is not null).Select(h => h!).ToList();
        var columns = o.Columns.Count == 0 ? model.Columns : o.Columns.Select(k => model.Columns.FirstOrDefault(c => c.Key == k)).Where(c => c is not null).Select(c => c!).ToList();

        return PdfDocument.Create(document => document.Page(page =>
        {
            if (thermal)
            {
                page.ContinuousSize(80, Unit.Millimetre);
                page.Margin(4, Unit.Millimetre);
            }
            else
            {
                page.Size(template.Paper == PaperSize.A5 ? PageSizes.A5 : PageSizes.A4);
                page.Margin(28);
            }

            page.DefaultTextStyle(t => t.FontFamily(PdfFonts.Families).FontSize(thermal ? 8 : 10).FontColor("#12312C"));
            if (arabic)
            {
                page.ContentFromRightToLeft();
            }

            page.Header().Column(col =>
            {
                col.Item().Row(row =>
                {
                    if (logo is not null && !thermal)
                    {
                        row.ConstantItem(70).Height(50).Image(logo).FitArea();
                    }

                    row.RelativeItem().PaddingHorizontal(8).Column(info =>
                    {
                        if (company is not null && o.ShowCompanyDetails)
                        {
                            info.Item().Text(arabic ? company.NameAr : company.NameEn).SemiBold().FontSize(thermal ? 10 : 13).FontColor("#0F4C45");
                        }

                        if (branch is not null && o.ShowBranch)
                        {
                            info.Item().Text(arabic ? branch.NameAr : branch.NameEn).FontColor("#4C6964");
                        }
                    });
                    row.RelativeItem().AlignRight().Column(title =>
                    {
                        title.Item().Text(Label(model.TitleAr, model.TitleEn)).SemiBold().FontSize(thermal ? 10 : 14);
                        title.Item().Text(model.Number).FontColor("#4C6964");
                        title.Item().Text(model.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)).FontColor("#4C6964");
                    });
                });
                col.Item().PaddingVertical(6).LineHorizontal(1).LineColor("#C9DED5");
            });

            page.Content().Column(col =>
            {
                col.Spacing(6);
                if (header.Count > 0 || custom.Count > 0)
                {
                    col.Item().Table(table =>
                    {
                        table.ColumnsDefinition(d =>
                        {
                            d.RelativeColumn(1);
                            d.RelativeColumn(2);
                        });
                        foreach (var field in header)
                        {
                            table.Cell().PaddingVertical(2).Text(Label(field.LabelAr, field.LabelEn)).FontColor("#4C6964");
                            table.Cell().PaddingVertical(2).Text(field.Value ?? "");
                        }

                        foreach (var (ar, en, value) in custom)
                        {
                            table.Cell().PaddingVertical(2).Text(Label(ar, en)).FontColor("#4C6964");
                            table.Cell().PaddingVertical(2).Text(value);
                        }
                    });
                }

                if (columns.Count > 0)
                {
                    col.Item().Table(table =>
                    {
                        table.ColumnsDefinition(d =>
                        {
                            foreach (var c in columns)
                            {
                                if (c.Numeric)
                                {
                                    d.RelativeColumn(1);
                                }
                                else
                                {
                                    d.RelativeColumn(3);
                                }
                            }
                        });
                        table.Header(h =>
                        {
                            foreach (var c in columns)
                            {
                                h.Cell().Background("#E6F2EC").Padding(4).Text(Label(c.LabelAr, c.LabelEn)).SemiBold();
                            }
                        });
                        foreach (var row in model.Rows)
                        {
                            foreach (var c in columns)
                            {
                                var cell = table.Cell().BorderBottom(0.5f).BorderColor("#C9DED5").Padding(4);
                                var text = row.GetValueOrDefault(c.Key) ?? "";
                                if (c.Numeric)
                                {
                                    cell.AlignRight().Text(text).DirectionFromLeftToRight();
                                }
                                else
                                {
                                    cell.Text(text);
                                }
                            }
                        }
                    });
                }

                if (o.ShowTotals && model.Totals.Count > 0)
                {
                    col.Item().AlignRight().Width(thermal ? 200 : 220).Background("#0F4C45").Padding(8).Column(totals =>
                    {
                        foreach (var total in model.Totals)
                        {
                            totals.Item().Row(r =>
                            {
                                r.RelativeItem().Text(Label(total.LabelAr, total.LabelEn)).FontColor("#BFE3D8");
                                r.AutoItem().Text(total.Value ?? "").SemiBold().FontColor("#FFFFFF").DirectionFromLeftToRight();
                            });
                        }
                    });
                }

                if (o.ShowAmountInWords && model.AmountForWords is { } amount)
                {
                    if (template.Language != PrintLanguage.English)
                    {
                        col.Item().Text(AmountInWords.Arabic(amount, model.CurrencyCode)).FontColor("#4C6964");
                    }

                    if (template.Language != PrintLanguage.Arabic)
                    {
                        col.Item().Text(AmountInWords.English(amount, model.CurrencyCode)).FontColor("#4C6964").DirectionFromLeftToRight();
                    }
                }

                foreach (var extra in model.Tables ?? [])
                {
                    col.Item().PaddingTop(4).Text(Label(extra.TitleAr, extra.TitleEn)).SemiBold();
                    col.Item().Table(table =>
                    {
                        table.ColumnsDefinition(d =>
                        {
                            foreach (var c in extra.Columns)
                            {
                                d.RelativeColumn(c.Numeric ? 1 : 2);
                            }
                        });
                        table.Header(h =>
                        {
                            foreach (var c in extra.Columns)
                            {
                                h.Cell().Background("#E6F2EC").Padding(3).Text(Label(c.LabelAr, c.LabelEn)).SemiBold();
                            }
                        });
                        foreach (var row in extra.Rows)
                        {
                            foreach (var c in extra.Columns)
                            {
                                var cell = table.Cell().BorderBottom(0.5f).BorderColor("#C9DED5").Padding(3);
                                var text = row.GetValueOrDefault(c.Key) ?? "";
                                if (c.Numeric)
                                {
                                    cell.AlignRight().Text(text).DirectionFromLeftToRight();
                                }
                                else
                                {
                                    cell.Text(text);
                                }
                            }
                        }
                    });
                }

                if (model.QrCode is { Length: > 0 } qr)
                {
                    col.Item().PaddingTop(6).AlignCenter().Width(thermal ? 110 : 120).Height(thermal ? 110 : 120).Image(qr).FitArea();
                }

                if (o.ShowNotes && !string.IsNullOrWhiteSpace(model.Notes))
                {
                    col.Item().Text(model.Notes);
                }
            });

            page.Footer().Column(f =>
            {
                var footer = template.Language switch
                {
                    PrintLanguage.Arabic => o.FooterAr,
                    PrintLanguage.English => o.FooterEn,
                    _ => string.Join("  |  ", new[] { o.FooterAr, o.FooterEn }.Where(s => !string.IsNullOrWhiteSpace(s))),
                };
                if (!string.IsNullOrWhiteSpace(footer))
                {
                    f.Item().AlignCenter().Text(footer).FontSize(8).FontColor("#4C6964");
                }

                if (!thermal)
                {
                    f.Item().AlignCenter().Text(t =>
                    {
                        t.CurrentPageNumber().FontSize(8);
                        t.Span(" / ").FontSize(8);
                        t.TotalPages().FontSize(8);
                    });
                }
            });
        })).GeneratePdf();
    }
}

/// <summary>Default A4 and 80mm templates for every printable document type, and an A4 one for the other printables (statements).</summary>
internal sealed class WorkspaceSeeder(IEnumerable<DocumentTypeDefinition> types, IEnumerable<PrintableDefinition> printables) : ITenantSeeder
{
    public int Order => 40;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<WorkspaceDbContext>();
        var printable = services.GetServices<IPrintModelProvider>().Select(p => p.DocumentTypeKey).ToHashSet();
        var existing = await db.PrintTemplates.Select(t => t.DocumentTypeKey).Distinct().ToListAsync(ct);
        foreach (var other in printables.Where(p => !existing.Contains(p.Key)).DistinctBy(p => p.Key))
        {
            db.PrintTemplates.Add(new PrintTemplate
            {
                DocumentTypeKey = other.Key,
                Name = "A4",
                Language = PrintLanguage.Bilingual,
                Paper = PaperSize.A4,
                IsDefault = !other.Thermal,
                Options = new PrintTemplateOptions { ShowAmountInWords = false },
            });
            if (other.Thermal)
            {
                // P13: a receipt or a shift report prints on the till's 80 mm roll by default.
                db.PrintTemplates.Add(new PrintTemplate
                {
                    DocumentTypeKey = other.Key,
                    Name = "80mm",
                    Language = PrintLanguage.Bilingual,
                    Paper = PaperSize.Thermal80,
                    IsDefault = true,
                    Options = new PrintTemplateOptions { ShowLogo = false, ShowAmountInWords = false },
                });
            }
        }

        foreach (var type in types.Where(t => printable.Contains(t.Key) && !existing.Contains(t.Key)))
        {
            db.PrintTemplates.Add(new PrintTemplate
            {
                DocumentTypeKey = type.Key,
                Name = "A4",
                Language = PrintLanguage.Bilingual,
                Paper = PaperSize.A4,
                IsDefault = true,
            });
            db.PrintTemplates.Add(new PrintTemplate
            {
                DocumentTypeKey = type.Key,
                Name = "80mm",
                Language = context.Country == "SA" ? PrintLanguage.Bilingual : PrintLanguage.Arabic,
                Paper = PaperSize.Thermal80,
                Options = new PrintTemplateOptions { ShowLogo = false, ShowAmountInWords = false },
            });
        }

        await db.SaveChangesAsync(ct);
    }
}
