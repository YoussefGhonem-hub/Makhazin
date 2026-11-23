using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Sales.Infrastructure.Migrations.Sales
{
    /// <inheritdoc />
    public partial class PosShiftSummary : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "JournalDeferred",
                schema: "sa",
                table: "Invoices",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "PosShiftId",
                schema: "sa",
                table: "Invoices",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SummaryStep",
                schema: "sa",
                table: "Invoices",
                type: "nvarchar(60)",
                maxLength: 60,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "JournalDeferred",
                schema: "sa",
                table: "CreditNotes",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "PosShiftId",
                schema: "sa",
                table: "CreditNotes",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SummaryStep",
                schema: "sa",
                table: "CreditNotes",
                type: "nvarchar(60)",
                maxLength: 60,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "TillRefund",
                schema: "sa",
                table: "CreditNotes",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.CreateIndex(
                name: "IX_Invoices_PosShiftId",
                schema: "sa",
                table: "Invoices",
                column: "PosShiftId",
                filter: "[PosShiftId] IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_CreditNotes_PosShiftId",
                schema: "sa",
                table: "CreditNotes",
                column: "PosShiftId",
                filter: "[PosShiftId] IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Invoices_PosShiftId",
                schema: "sa",
                table: "Invoices");

            migrationBuilder.DropIndex(
                name: "IX_CreditNotes_PosShiftId",
                schema: "sa",
                table: "CreditNotes");

            migrationBuilder.DropColumn(
                name: "JournalDeferred",
                schema: "sa",
                table: "Invoices");

            migrationBuilder.DropColumn(
                name: "PosShiftId",
                schema: "sa",
                table: "Invoices");

            migrationBuilder.DropColumn(
                name: "SummaryStep",
                schema: "sa",
                table: "Invoices");

            migrationBuilder.DropColumn(
                name: "JournalDeferred",
                schema: "sa",
                table: "CreditNotes");

            migrationBuilder.DropColumn(
                name: "PosShiftId",
                schema: "sa",
                table: "CreditNotes");

            migrationBuilder.DropColumn(
                name: "SummaryStep",
                schema: "sa",
                table: "CreditNotes");

            migrationBuilder.DropColumn(
                name: "TillRefund",
                schema: "sa",
                table: "CreditNotes");
        }
    }
}
