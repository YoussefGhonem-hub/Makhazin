using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Workspace.Application;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

public sealed class AmountInWordsTests
{
    [Theory]
    [InlineData(1250.50, "EGP", "فقط ألف ومائتان وخمسون جنيهاً مصرياً وخمسون قرشاً لا غير")]
    [InlineData(1, "EGP", "فقط جنيه مصري واحد لا غير")]
    [InlineData(2, "EGP", "فقط جنيهان مصريان لا غير")]
    [InlineData(3, "EGP", "فقط ثلاثة جنيهات لا غير")]
    [InlineData(11, "EGP", "فقط أحد عشر جنيهاً مصرياً لا غير")]
    [InlineData(21, "EGP", "فقط واحد وعشرون جنيهاً مصرياً لا غير")]
    [InlineData(100, "EGP", "فقط مائة جنيه مصري لا غير")]
    [InlineData(2000, "EGP", "فقط ألفان جنيه مصري لا غير")]
    [InlineData(5000, "EGP", "فقط خمسة آلاف جنيه مصري لا غير")]
    [InlineData(1000000, "EGP", "فقط مليون جنيه مصري لا غير")]
    [InlineData(15.25, "SAR", "فقط خمسة عشر ريالاً سعودياً وخمس وعشرون هللة لا غير")]
    [InlineData(0.05, "SAR", "فقط صفر ريال سعودي وخمس هللات لا غير")]
    public void Arabic(decimal amount, string currency, string expected) => Assert.Equal(expected, AmountInWords.Arabic(amount, currency));

    [Theory]
    [InlineData(1250.50, "EGP", "Only one thousand two hundred fifty Egyptian pounds and fifty piasters")]
    [InlineData(15.25, "SAR", "Only fifteen Saudi riyals and twenty-five halalas")]
    [InlineData(1000000, "EGP", "Only one million Egyptian pounds")]
    public void English(decimal amount, string currency, string expected) => Assert.Equal(expected, AmountInWords.English(amount, currency));
}

public sealed class ArabicTextTests
{
    [Theory]
    [InlineData("أحمد", "احمد")]
    [InlineData("إسلام", "اسلام")]
    [InlineData("مدرسة", "مدرسه")]
    [InlineData("مستشفى", "مستشفي")]
    [InlineData("مُحَمَّد", "محمد")]
    [InlineData("فاتورة ١٢٣", "فاتوره 123")]
    [InlineData("  Two   Spaces ", "two spaces")]
    public void Normalizes_for_search(string input, string expected) => Assert.Equal(expected, ArabicText.Normalize(input));
}

public sealed class ApprovalRuleTests
{
    private static readonly Guid Company = Guid.NewGuid();
    private static readonly Guid Branch = Guid.NewGuid();

    [Fact]
    public void A_rule_applies_when_every_condition_holds_and_the_scope_matches()
    {
        var rule = new ApprovalRule
        {
            Conditions =
            [
                new ApprovalCondition { Fact = "amount", Operator = ConditionOperator.GreaterThan, Value = 1000 },
                new ApprovalCondition { Fact = "discountPercent", Operator = ConditionOperator.GreaterOrEqual, Value = 10 },
            ],
        };

        Assert.True(rule.Applies(Company, Branch, new Dictionary<string, decimal> { ["amount"] = 5000, ["discountPercent"] = 10 }));
        Assert.False(rule.Applies(Company, Branch, new Dictionary<string, decimal> { ["amount"] = 5000, ["discountPercent"] = 5 }));
        Assert.False(rule.Applies(Company, Branch, new Dictionary<string, decimal> { ["amount"] = 5000 }));

        rule.BranchId = Guid.NewGuid();
        Assert.False(rule.Applies(Company, Branch, new Dictionary<string, decimal> { ["amount"] = 5000, ["discountPercent"] = 50 }));
        rule.BranchId = null;
        rule.IsActive = false;
        Assert.False(rule.Applies(Company, Branch, new Dictionary<string, decimal> { ["amount"] = 5000, ["discountPercent"] = 50 }));
    }

    [Fact]
    public void A_rule_without_conditions_applies_to_every_document()
    {
        Assert.True(new ApprovalRule().Applies(Company, Branch, new Dictionary<string, decimal>()));
    }
}

public sealed class NewIdTests
{
    [Fact]
    public void Ids_are_unique_and_increase_in_sql_server_order()
    {
        var ids = Enumerable.Range(0, 1000).Select(_ => NewId.Next()).ToList();
        Assert.Equal(ids.Count, ids.Distinct().Count());
        var sql = ids.Select(i => new System.Data.SqlTypes.SqlGuid(i)).ToList();
        for (var i = 1; i < sql.Count; i++)
        {
            Assert.True(sql[i].CompareTo(sql[i - 1]) > 0);
        }
    }
}
