using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Partners.Infrastructure.Migrations.Partners
{
    /// <inheritdoc />
    public partial class ManualPaymentHolds : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_PaymentHolds_Active",
                schema: "bp",
                table: "PaymentHolds");

            migrationBuilder.AddColumn<bool>(
                name: "IsManual",
                schema: "bp",
                table: "PaymentHolds",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.CreateIndex(
                name: "IX_PaymentHolds_Active",
                schema: "bp",
                table: "PaymentHolds",
                columns: new[] { "SourceType", "SourceId", "IsManual" },
                unique: true,
                filter: "[ReleasedAt] IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_PaymentHolds_SourceType_SourceId",
                schema: "bp",
                table: "PaymentHolds",
                columns: new[] { "SourceType", "SourceId" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_PaymentHolds_Active",
                schema: "bp",
                table: "PaymentHolds");

            migrationBuilder.DropIndex(
                name: "IX_PaymentHolds_SourceType_SourceId",
                schema: "bp",
                table: "PaymentHolds");

            migrationBuilder.DropColumn(
                name: "IsManual",
                schema: "bp",
                table: "PaymentHolds");

            migrationBuilder.CreateIndex(
                name: "IX_PaymentHolds_Active",
                schema: "bp",
                table: "PaymentHolds",
                columns: new[] { "SourceType", "SourceId" },
                unique: true,
                filter: "[ReleasedAt] IS NULL");
        }
    }
}
