using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Tax.Infrastructure.Migrations.Tax
{
    /// <inheritdoc />
    public partial class EtaReceiptSettings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "EReceiptSettings",
                schema: "tax",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    CompanyId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Enabled = table.Column<bool>(type: "bit", nullable: false),
                    EnabledFrom = table.Column<DateOnly>(type: "date", nullable: true),
                    Environment = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    PortalUrl = table.Column<string>(type: "nvarchar(200)", maxLength: 200, nullable: true),
                    Rin = table.Column<string>(type: "nvarchar(30)", maxLength: 30, nullable: true),
                    ActivityCode = table.Column<string>(type: "nvarchar(10)", maxLength: 10, nullable: true),
                    BuyerIdThreshold = table.Column<decimal>(type: "decimal(19,4)", precision: 19, scale: 4, nullable: false),
                    ClientIdProtected = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: true),
                    ClientSecretProtected = table.Column<string>(type: "nvarchar(4000)", maxLength: 4000, nullable: true),
                    ClientIdHint = table.Column<string>(type: "nvarchar(20)", maxLength: 20, nullable: true),
                    CredentialsUpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    CredentialsUpdatedBy = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    CreatedBy = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    UpdatedBy = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    RowVersion = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false),
                    PeriodEnd = table.Column<DateTime>(type: "datetime2", nullable: false)
                        .Annotation("SqlServer:TemporalIsPeriodEndColumn", true),
                    PeriodStart = table.Column<DateTime>(type: "datetime2", nullable: false)
                        .Annotation("SqlServer:TemporalIsPeriodStartColumn", true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_EReceiptSettings", x => x.Id);
                })
                .Annotation("SqlServer:IsTemporal", true)
                .Annotation("SqlServer:TemporalHistoryTableName", "EReceiptSettingsHistory")
                .Annotation("SqlServer:TemporalHistoryTableSchema", "tax")
                .Annotation("SqlServer:TemporalPeriodEndColumnName", "PeriodEnd")
                .Annotation("SqlServer:TemporalPeriodStartColumnName", "PeriodStart");

            migrationBuilder.CreateIndex(
                name: "IX_EReceiptSettings_CompanyId",
                schema: "tax",
                table: "EReceiptSettings",
                column: "CompanyId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "EReceiptSettings",
                schema: "tax")
                .Annotation("SqlServer:IsTemporal", true)
                .Annotation("SqlServer:TemporalHistoryTableName", "EReceiptSettingsHistory")
                .Annotation("SqlServer:TemporalHistoryTableSchema", "tax")
                .Annotation("SqlServer:TemporalPeriodEndColumnName", "PeriodEnd")
                .Annotation("SqlServer:TemporalPeriodStartColumnName", "PeriodStart");
        }
    }
}
