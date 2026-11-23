using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Identity.Infrastructure.Migrations.Identity
{
    /// <inheritdoc />
    public partial class PlatformRolesTrustedDevices : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PlatformRoles",
                schema: "identity",
                table: "Users",
                type: "nvarchar(max)",
                nullable: false,
                defaultValue: "[]");

            migrationBuilder.AddColumn<bool>(
                name: "SupportCanWrite",
                schema: "identity",
                table: "Sessions",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "TrustedDeviceId",
                schema: "identity",
                table: "Sessions",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Sessions_TrustedDeviceId",
                schema: "identity",
                table: "Sessions",
                column: "TrustedDeviceId",
                filter: "[TrustedDeviceId] IS NOT NULL");

            // Platform administrators flagged before the platform roles existed hold the admin role.
            migrationBuilder.Sql("UPDATE [identity].[Users] SET [PlatformRoles] = N'[\"admin\"]' WHERE [IsPlatformAdmin] = 1;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Sessions_TrustedDeviceId",
                schema: "identity",
                table: "Sessions");

            migrationBuilder.DropColumn(
                name: "PlatformRoles",
                schema: "identity",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "SupportCanWrite",
                schema: "identity",
                table: "Sessions");

            migrationBuilder.DropColumn(
                name: "TrustedDeviceId",
                schema: "identity",
                table: "Sessions");
        }
    }
}
