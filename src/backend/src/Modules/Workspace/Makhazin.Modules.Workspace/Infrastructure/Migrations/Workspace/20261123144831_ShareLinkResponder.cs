using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Workspace.Infrastructure.Migrations.Workspace
{
    /// <inheritdoc />
    public partial class ShareLinkResponder : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "ResponderIp",
                schema: "ws",
                table: "ShareLinks",
                type: "nvarchar(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ResponderUserAgent",
                schema: "ws",
                table: "ShareLinks",
                type: "nvarchar(512)",
                maxLength: 512,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "ResponderIp",
                schema: "ws",
                table: "ShareLinks");

            migrationBuilder.DropColumn(
                name: "ResponderUserAgent",
                schema: "ws",
                table: "ShareLinks");
        }
    }
}
