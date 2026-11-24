using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Platform.Infrastructure.Migrations.Platform
{
    /// <inheritdoc />
    public partial class TenantRegion : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Region",
                schema: "platform",
                table: "Tenants",
                type: "nvarchar(32)",
                maxLength: 32,
                nullable: false,
                defaultValue: "");

            migrationBuilder.CreateIndex(
                name: "IX_Tenants_Region_Status",
                schema: "platform",
                table: "Tenants",
                columns: new[] { "Region", "Status" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Tenants_Region_Status",
                schema: "platform",
                table: "Tenants");

            migrationBuilder.DropColumn(
                name: "Region",
                schema: "platform",
                table: "Tenants");
        }
    }
}
