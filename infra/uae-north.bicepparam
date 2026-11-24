// The Egyptian stamp (ADR 0002): Egyptian tenants in Azure UAE North, under the PDPC cross-border transfer licence.
//
//   az deployment group create --resource-group <rg> --parameters infra/uae-north.bicepparam
//
// Values that differ per subscription come from environment variables (CI sets them from the GitHub environment
// "uae-north"); the defaults below are placeholders: set the SQL admin group before the first deployment.
using './main.bicep'

param regionKey = 'uae-north'
param location = 'uaenorth'
param environmentName = readEnvironmentVariable('MAKHAZIN_ENVIRONMENT', 'prod')
param publicHostName = readEnvironmentVariable('MAKHAZIN_PUBLIC_HOST', 'eg.makhazin.app')
param imageTag = readEnvironmentVariable('IMAGE_TAG', 'latest')
param containerRegistryName = readEnvironmentVariable('AZURE_ACR_NAME', '')
param createContainerRegistry = true
param sqlAdminGroupName = readEnvironmentVariable('SQL_ADMIN_GROUP_NAME', '<entra-sql-admins-group>')
param sqlAdminGroupObjectId = readEnvironmentVariable('SQL_ADMIN_GROUP_OBJECT_ID', '00000000-0000-0000-0000-000000000000')

// UAE North has availability zones: Zone / Standard_ZRS cost more and survive a zone outage.
param sqlBackupRedundancy = 'Local'
param storageSku = 'Standard_LRS'
param elasticPoolDtu = 100
param catalogBackupRetentionDays = 14

param deployRedis = false
param deployEmail = true
param emailDataLocation = 'UAE'
