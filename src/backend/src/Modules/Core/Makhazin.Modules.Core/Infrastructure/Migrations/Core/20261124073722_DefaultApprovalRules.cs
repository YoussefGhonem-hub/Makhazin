using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Core.Infrastructure.Migrations.Core
{
    /// <inheritdoc />
    public partial class DefaultApprovalRules : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "EscalateToRoleId",
                schema: "core",
                table: "ApprovalSteps",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "EscalateToRoleId",
                schema: "core",
                table: "ApprovalRuleSteps",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SeedKey",
                schema: "core",
                table: "ApprovalRules",
                type: "nvarchar(100)",
                maxLength: 100,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "SeedMarkers",
                schema: "core",
                columns: table => new
                {
                    Key = table.Column<string>(type: "nvarchar(200)", maxLength: 200, nullable: false),
                    AppliedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SeedMarkers", x => x.Key);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "SeedMarkers",
                schema: "core");

            migrationBuilder.DropColumn(
                name: "EscalateToRoleId",
                schema: "core",
                table: "ApprovalSteps");

            migrationBuilder.DropColumn(
                name: "EscalateToRoleId",
                schema: "core",
                table: "ApprovalRuleSteps");

            migrationBuilder.DropColumn(
                name: "SeedKey",
                schema: "core",
                table: "ApprovalRules");
        }
    }
}
