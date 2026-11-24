using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Makhazin.Modules.Pos.Infrastructure.Migrations.Pos
{
    /// <inheritdoc />
    public partial class EtaReceipts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "EReceiptAlertBasis",
                schema: "pos",
                table: "Devices",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "EReceiptAlertLevel",
                schema: "pos",
                table: "Devices",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "EtaActivatedAt",
                schema: "pos",
                table: "Devices",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "EtaActivatedBy",
                schema: "pos",
                table: "Devices",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "EtaDeactivatedAt",
                schema: "pos",
                table: "Devices",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "EtaModel",
                schema: "pos",
                table: "Devices",
                type: "nvarchar(100)",
                maxLength: 100,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "EtaOsVersion",
                schema: "pos",
                table: "Devices",
                type: "nvarchar(100)",
                maxLength: 100,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "EtaSerial",
                schema: "pos",
                table: "Devices",
                type: "nvarchar(100)",
                maxLength: 100,
                nullable: false,
                defaultValue: "");

            migrationBuilder.AddColumn<string>(
                name: "EtaState",
                schema: "pos",
                table: "Devices",
                type: "nvarchar(40)",
                maxLength: 40,
                nullable: false,
                defaultValue: "Pending");

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "HeartbeatAt",
                schema: "pos",
                table: "Devices",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "OldestPendingIssuedAt",
                schema: "pos",
                table: "Devices",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "PendingReceipts",
                schema: "pos",
                table: "Devices",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.CreateTable(
                name: "EReceipts",
                schema: "pos",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ReceiptId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Kind = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    SalesDocumentType = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    SalesDocumentId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    CompanyId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    BranchId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    TerminalId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    DeviceId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    PosSerial = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: false),
                    ReceiptNumber = table.Column<string>(type: "nvarchar(60)", maxLength: 60, nullable: false),
                    ChainSequence = table.Column<long>(type: "bigint", nullable: true),
                    Uuid = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: true),
                    PreviousUuid = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: true),
                    ReferenceUuid = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: true),
                    ReferenceOldUuid = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: true),
                    DateTimeIssued = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    ReceivedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    SubmitBy = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    ArrivedLate = table.Column<bool>(type: "bit", nullable: false),
                    State = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    ChainStatus = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    Issues = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: true),
                    QrPayload = table.Column<string>(type: "nvarchar(500)", maxLength: 500, nullable: true),
                    TotalAmount = table.Column<decimal>(type: "decimal(19,5)", precision: 19, scale: 5, nullable: true),
                    RawJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    Attempts = table.Column<int>(type: "int", nullable: false),
                    LastAttemptAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    SubmissionUuid = table.Column<string>(type: "nvarchar(60)", maxLength: 60, nullable: true),
                    LongId = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: true),
                    StatusMessage = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: true),
                    CorrectionOfId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    CorrectedById = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    LateAlertSentAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    CorrectionAlertSentAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    CreatedBy = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                    UpdatedBy = table.Column<Guid>(type: "uniqueidentifier", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_EReceipts", x => x.Id);
                });

            // D11: a device registered before e-receipts gets its ETA serial now (never changed afterwards, never reused); a revoked one is
            // deactivated. NEWID is evaluated per row.
            migrationBuilder.Sql("UPDATE [pos].[Devices] SET [EtaSerial] = CONCAT('MKZ-', LEFT(REPLACE(CONVERT(varchar(36), NEWID()), '-', ''), 16)) WHERE [EtaSerial] = '';");
            migrationBuilder.Sql("UPDATE [pos].[Devices] SET [EtaState] = 'Deactivated', [EtaDeactivatedAt] = [RevokedAt] WHERE [RevokedAt] IS NOT NULL;");

            migrationBuilder.CreateIndex(
                name: "IX_Devices_EtaSerial",
                schema: "pos",
                table: "Devices",
                column: "EtaSerial",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_EReceipts_CompanyId_State_DateTimeIssued",
                schema: "pos",
                table: "EReceipts",
                columns: new[] { "CompanyId", "State", "DateTimeIssued" });

            migrationBuilder.CreateIndex(
                name: "IX_EReceipts_CorrectionOfId",
                schema: "pos",
                table: "EReceipts",
                column: "CorrectionOfId",
                filter: "[CorrectionOfId] IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_EReceipts_DeviceId_ChainSequence",
                schema: "pos",
                table: "EReceipts",
                columns: new[] { "DeviceId", "ChainSequence" });

            migrationBuilder.CreateIndex(
                name: "IX_EReceipts_DeviceId_Uuid",
                schema: "pos",
                table: "EReceipts",
                columns: new[] { "DeviceId", "Uuid" });

            migrationBuilder.CreateIndex(
                name: "IX_EReceipts_ReceiptId",
                schema: "pos",
                table: "EReceipts",
                column: "ReceiptId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "EReceipts",
                schema: "pos");

            migrationBuilder.DropIndex(
                name: "IX_Devices_EtaSerial",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EReceiptAlertBasis",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EReceiptAlertLevel",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaActivatedAt",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaActivatedBy",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaDeactivatedAt",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaModel",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaOsVersion",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaSerial",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "EtaState",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "HeartbeatAt",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "OldestPendingIssuedAt",
                schema: "pos",
                table: "Devices");

            migrationBuilder.DropColumn(
                name: "PendingReceipts",
                schema: "pos",
                table: "Devices");
        }
    }
}
