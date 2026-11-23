using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Platform.Infrastructure.Migrations.Platform
{
    /// <inheritdoc />
    public partial class SupportWriteConsent : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "AllowChanges",
                schema: "platform",
                table: "SupportAccessGrants",
                type: "bit",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "AllowChanges",
                schema: "platform",
                table: "SupportAccessGrants");
        }
    }
}
