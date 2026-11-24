// The Saudi stamp (ADR 0002): Saudi tenants in Azure Saudi Arabia East, because the VAT Implementing Regulations
// Art. 66(3) require a resident taxable person's records on a server in the Kingdom. Deploy it when the first Saudi
// tenant signs (after confirming the region's GA for Azure SQL and App Service); never park Saudi tenants in the UAE.
//
//   az deployment group create --resource-group <rg> --parameters infra/ksa-east.bicepparam
//
// Values that differ per subscription come from environment variables (CI sets them from the GitHub environment
// "ksa-east"); the defaults below are placeholders: set the SQL admin group before the first deployment.
using './main.bicep'

param regionKey = 'ksa-east'
param location = 'saudiarabiaeast'
param environmentName = readEnvironmentVariable('MAKHAZIN_ENVIRONMENT', 'prod')
param publicHostName = readEnvironmentVariable('MAKHAZIN_PUBLIC_HOST', 'sa.makhazin.app')
param imageTag = readEnvironmentVariable('IMAGE_TAG', 'latest')
param containerRegistryName = readEnvironmentVariable('AZURE_ACR_NAME', '')
param createContainerRegistry = true
param sqlAdminGroupName = readEnvironmentVariable('SQL_ADMIN_GROUP_NAME', '<entra-sql-admins-group>')
param sqlAdminGroupObjectId = readEnvironmentVariable('SQL_ADMIN_GROUP_OBJECT_ID', '00000000-0000-0000-0000-000000000000')

// No paired region: backups stay Local (or Zone, if the region offers zone-redundant backup storage), never Geo.
param sqlBackupRedundancy = 'Local'
param storageSku = 'Standard_LRS'
param elasticPoolDtu = 100
param catalogBackupRetentionDays = 14

param deployRedis = false
// Communication Services has no data location in the Kingdom: the closest is the UAE. Emails stay minimal.
param deployEmail = true
param emailDataLocation = 'UAE'
