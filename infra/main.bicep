// Makhazin: one stamp (ADR 0002, decision D2). Every region gets an identical stamp: Egyptian tenants in UAE North,
// Saudi tenants in Saudi Arabia East (deployed when the first Saudi tenant signs). A stamp serves only its own region's
// tenants (Hosting:Region) and keeps every byte of tenant data in that region: SQL (with local or zone backups, never geo),
// blobs, keys, logs and telemetry.
//
//   az deployment group create --resource-group <rg> --parameters infra/uae-north.bicepparam
//
// Nothing here holds a secret: the API reaches Azure with its managed identity; the connection strings of Redis and
// Communication Services are written into the stamp's Key Vault at deployment; the JWT signing key is added by the
// operator (ADR 0002, operator checklist). The SQL server accepts Entra ID only.

targetScope = 'resourceGroup'

// ---------------------------------------------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------------------------------------------

@description('The region key this stamp serves (Hosting:Region): uae-north for Egyptian tenants, ksa-east for Saudi tenants.')
@allowed([
  'uae-north'
  'ksa-east'
])
param regionKey string

@description('The Azure region of every regional resource: uaenorth or saudiarabiaeast.')
param location string = resourceGroup().location

@description('The environment of the stamp.')
@allowed([
  'test'
  'prod'
])
param environmentName string = 'prod'

@description('The public host name of the stamp (eg.makhazin.app, sa.makhazin.app): App:PublicUrl and CORS. Bind it to the Web App after DNS points to it.')
param publicHostName string

@description('The tag of the makhazin-api image to run (the commit SHA from CI).')
param imageTag string = 'latest'

@description('The stamp\'s container registry: empty for the generated name.')
param containerRegistryName string = ''

@description('Create the container registry (true), or use an existing one of that name in this resource group.')
param createContainerRegistry bool = true

@description('The Entra ID group that administers the SQL server (display name). There are no SQL logins.')
param sqlAdminGroupName string

@description('The object id of that Entra ID group.')
param sqlAdminGroupObjectId string

@description('Backup storage redundancy of the catalog (the API creates tenant databases with Tenancy:BackupStorageRedundancy). Never Geo: Saudi Arabia East has no paired region.')
@allowed([
  'Local'
  'Zone'
])
param sqlBackupRedundancy string = 'Local'

@description('eDTUs of the Standard elastic pool that holds the catalog and every tenant database (100 eDTU: 100 GB included, up to 200 databases).')
@allowed([
  50
  100
  200
  300
])
param elasticPoolDtu int = 100

@description('Point-in-time restore window of the catalog, in days (tenant databases keep the default 7 until raised per database).')
@minValue(7)
@maxValue(35)
param catalogBackupRetentionDays int = 14

@description('Redundancy of the blob storage (attachments, generated files, the Data Protection key ring).')
@allowed([
  'Standard_LRS'
  'Standard_ZRS'
])
param storageSku string = 'Standard_LRS'

@description('Deploy Azure Cache for Redis: the SignalR backplane, needed only when the Web App runs more than one instance.')
param deployRedis bool = false

@description('Deploy Azure Communication Services Email (an Azure-managed sender domain) as the email sender.')
param deployEmail bool = true

@description('Where Communication Services keeps email data. There is no Saudi location: keep emails to Saudi tenants minimal (links, not documents).')
param emailDataLocation string = 'UAE'

@description('Tags on every resource.')
param tags object = {}

// ---------------------------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------------------------

var shortRegion = {
  'uae-north': 'uaen'
  'ksa-east': 'ksae'
}[regionKey]
var prefix = 'mkz-${environmentName}-${shortRegion}'
var suffix = take(uniqueString(resourceGroup().id), 6)
var registryName = empty(containerRegistryName) ? 'mkz${environmentName}${shortRegion}${suffix}' : containerRegistryName
var loginServer = '${registryName}${environment().suffixes.acrLoginServer}'
var storageName = 'mkz${environmentName}${shortRegion}${suffix}'
var vaultName = '${prefix}-kv-${suffix}'
var sqlServerName = '${prefix}-sql-${suffix}'
var poolName = 'tenants'
var catalogName = 'Makhazin_Platform'
var apiName = '${prefix}-api-${suffix}'
var allTags = union(tags, {
  application: 'makhazin'
  stamp: regionKey
  environment: environmentName
})

// Built-in roles of the API's managed identity.
var roles = {
  acrPull: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
  storageBlobDataContributor: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
  keyVaultSecretsUser: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
  keyVaultCryptoUser: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '12338af0-0e69-4776-bea7-57ae8d297424')
}

// ---------------------------------------------------------------------------------------------------------------
// Monitoring: one Log Analytics workspace and Application Insights per stamp (the data stays in the region)
// ---------------------------------------------------------------------------------------------------------------

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${prefix}-logs'
  location: location
  tags: allTags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${prefix}-insights'
  location: location
  tags: allTags
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    IngestionMode: 'LogAnalytics'
    DisableIpMasking: false
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Container registry
// ---------------------------------------------------------------------------------------------------------------

resource newRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' = if (createContainerRegistry) {
  name: registryName
  location: location
  tags: allTags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}

// ---------------------------------------------------------------------------------------------------------------
// Storage: attachments and generated files (container files), the Data Protection key ring (container dataprotection)
// ---------------------------------------------------------------------------------------------------------------

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  tags: allTags
  sku: {
    name: storageSku
  }
  kind: 'StorageV2'
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: {
      enabled: true
      days: 14
    }
    containerDeleteRetentionPolicy: {
      enabled: true
      days: 14
    }
  }
}

resource filesContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'files'
  properties: {
    publicAccess: 'None'
  }
}

resource keyRingContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'dataprotection'
  properties: {
    publicAccess: 'None'
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Key Vault (RBAC): the configuration's secrets and the key that wraps the Data Protection key ring.
// The Saudi stamp's vault later holds the ZATCA stamping keys too (non-exportable, P45).
// ---------------------------------------------------------------------------------------------------------------

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: vaultName
  location: location
  tags: allTags
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

resource keyRingKey 'Microsoft.KeyVault/vaults/keys@2023-07-01' = {
  parent: vault
  name: 'dataprotection'
  properties: {
    kty: 'RSA'
    keySize: 2048
    keyOps: [
      'wrapKey'
      'unwrapKey'
    ]
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Azure SQL: an Entra-only logical server, a Standard elastic pool for the tenant databases, and the catalog
// (tenants, users, Hangfire) in the same pool. The API creates each tenant database in the pool (Tenancy:ElasticPool).
// ---------------------------------------------------------------------------------------------------------------

resource sql 'Microsoft.Sql/servers@2021-11-01' = {
  name: sqlServerName
  location: location
  tags: allTags
  properties: {
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Enabled'
    administrators: {
      administratorType: 'ActiveDirectory'
      azureADOnlyAuthentication: true
      login: sqlAdminGroupName
      sid: sqlAdminGroupObjectId
      principalType: 'Group'
      tenantId: subscription().tenantId
    }
  }
}

// App Service reaches the server over the Azure backbone; authentication is Entra ID only (a private endpoint is deferred, ADR 0002).
resource sqlAzureAccess 'Microsoft.Sql/servers/firewallRules@2021-11-01' = {
  parent: sql
  name: 'AllowAllWindowsAzureIps'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource pool 'Microsoft.Sql/servers/elasticPools@2021-11-01' = {
  parent: sql
  name: poolName
  location: location
  tags: allTags
  sku: {
    name: 'StandardPool'
    tier: 'Standard'
    capacity: elasticPoolDtu
  }
  properties: {
    maxSizeBytes: 107374182400
    perDatabaseSettings: {
      minCapacity: 0
      maxCapacity: min(elasticPoolDtu, 100)
    }
    zoneRedundant: false
  }
}

resource catalog 'Microsoft.Sql/servers/databases@2021-11-01' = {
  parent: sql
  name: catalogName
  location: location
  tags: allTags
  properties: {
    elasticPoolId: pool.id
    requestedBackupStorageRedundancy: sqlBackupRedundancy
  }
}

resource catalogRetention 'Microsoft.Sql/servers/databases/backupShortTermRetentionPolicies@2021-11-01' = {
  parent: catalog
  name: 'default'
  properties: {
    retentionDays: catalogBackupRetentionDays
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Optional: Redis (the SignalR backplane) and Communication Services Email. Their connection strings go into Key Vault,
// where the API's configuration reads them (Redis--ConnectionString, Email--Acs--ConnectionString).
// ---------------------------------------------------------------------------------------------------------------

resource redis 'Microsoft.Cache/redis@2024-03-01' = if (deployRedis) {
  name: '${prefix}-redis-${suffix}'
  location: location
  tags: allTags
  properties: {
    sku: {
      name: 'Standard'
      family: 'C'
      capacity: 1
    }
    enableNonSslPort: false
    minimumTlsVersion: '1.2'
  }
}

resource redisSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (deployRedis) {
  parent: vault
  name: 'Redis--ConnectionString'
  properties: {
    value: deployRedis ? '${redis.properties.hostName}:6380,password=${redis.listKeys().primaryKey},ssl=True,abortConnect=False' : ''
  }
}

resource emailService 'Microsoft.Communication/emailServices@2023-04-01' = if (deployEmail) {
  name: '${prefix}-email-${suffix}'
  location: 'global'
  tags: allTags
  properties: {
    dataLocation: emailDataLocation
  }
}

resource emailDomain 'Microsoft.Communication/emailServices/domains@2023-04-01' = if (deployEmail) {
  parent: emailService
  name: 'AzureManagedDomain'
  location: 'global'
  tags: allTags
  properties: {
    domainManagement: 'AzureManaged'
    userEngagementTracking: 'Disabled'
  }
}

resource communication 'Microsoft.Communication/communicationServices@2023-04-01' = if (deployEmail) {
  name: '${prefix}-acs-${suffix}'
  location: 'global'
  tags: allTags
  properties: {
    dataLocation: emailDataLocation
    linkedDomains: [
      emailDomain.id
    ]
  }
}

resource emailSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (deployEmail) {
  parent: vault
  name: 'Email--Acs--ConnectionString'
  properties: {
    value: deployEmail ? communication.listKeys().primaryConnectionString : ''
  }
}

// ---------------------------------------------------------------------------------------------------------------
// App Service: one Premium v3 Linux plan; the API container (which also serves the PWA from the same origin) with a
// system-assigned managed identity, Hangfire running inside it.
// ---------------------------------------------------------------------------------------------------------------

resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: '${prefix}-plan'
  location: location
  tags: allTags
  kind: 'linux'
  sku: {
    name: 'P1v3'
    tier: 'PremiumV3'
    capacity: 1
  }
  properties: {
    reserved: true
  }
}

var sqlConnection = 'Server=tcp:${sql.properties.fullyQualifiedDomainName},1433;Database=${catalogName};Authentication=Active Directory Managed Identity;Encrypt=True;TrustServerCertificate=False;Connect Timeout=60'

var baseSettings = [
  { name: 'ASPNETCORE_ENVIRONMENT', value: 'Production' }
  { name: 'ASPNETCORE_FORWARDEDHEADERS_ENABLED', value: 'true' }
  { name: 'WEBSITES_PORT', value: '8080' }
  { name: 'WEBSITES_ENABLE_APP_SERVICE_STORAGE', value: 'false' }
  { name: 'Hosting__Region', value: regionKey }
  { name: 'ConnectionStrings__Platform', value: sqlConnection }
  { name: 'Tenancy__ElasticPool', value: poolName }
  { name: 'Tenancy__BackupStorageRedundancy', value: sqlBackupRedundancy }
  { name: 'Azure__Credential', value: 'ManagedIdentity' }
  { name: 'KeyVault__Uri', value: vault.properties.vaultUri }
  { name: 'DataProtection__BlobUri', value: '${storage.properties.primaryEndpoints.blob}dataprotection/keys.xml' }
  { name: 'DataProtection__KeyVaultKeyId', value: keyRingKey.properties.keyUri }
  { name: 'Storage__Provider', value: 'AzureBlob' }
  { name: 'Storage__Blob__ServiceUri', value: storage.properties.primaryEndpoints.blob }
  { name: 'Storage__Blob__Container', value: 'files' }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
  { name: 'App__PublicUrl', value: 'https://${publicHostName}' }
  { name: 'Cors__Origins__0', value: 'https://${publicHostName}' }
  { name: 'Jobs__Enabled', value: 'true' }
]

var emailSettings = deployEmail ? [
  { name: 'Email__Mode', value: 'Acs' }
  { name: 'Email__From', value: 'Makhazin <DoNotReply@${emailDomain.properties.mailFromSenderDomain}>' }
] : []

resource api 'Microsoft.Web/sites@2023-12-01' = {
  name: apiName
  location: location
  tags: allTags
  kind: 'app,linux,container'
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    // SignalR negotiates and connects on the same instance once there is more than one (with the Redis backplane).
    clientAffinityEnabled: true
    siteConfig: {
      linuxFxVersion: 'DOCKER|${loginServer}/makhazin-api:${imageTag}'
      acrUseManagedIdentityCreds: true
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      webSocketsEnabled: true
      healthCheckPath: '/health'
      appSettings: concat(baseSettings, emailSettings)
    }
  }
}

resource scmBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = {
  parent: api
  name: 'scm'
  properties: {
    allow: false
  }
}

resource ftpBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = {
  parent: api
  name: 'ftp'
  properties: {
    allow: false
  }
}

// Console and platform logs to the stamp's workspace. HTTP logs are left out: they record query strings.
resource apiDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'logs'
  scope: api
  properties: {
    workspaceId: logs.id
    logs: [
      {
        category: 'AppServiceConsoleLogs'
        enabled: true
      }
      {
        category: 'AppServiceAppLogs'
        enabled: true
      }
      {
        category: 'AppServicePlatformLogs'
        enabled: true
      }
    ]
    metrics: [
      {
        category: 'AllMetrics'
        enabled: true
      }
    ]
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The API's managed identity: pull its image, read and write blobs, read secrets, wrap and unwrap with the key.
// Its SQL rights are granted in T-SQL by the Entra admin (ADR 0002, operator checklist).
// ---------------------------------------------------------------------------------------------------------------

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, api.id, roles.acrPull)
  scope: registry
  properties: {
    roleDefinitionId: roles.acrPull
    principalId: api.identity.principalId
    principalType: 'ServicePrincipal'
  }
  dependsOn: [
    newRegistry
  ]
}

resource blobAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, api.id, roles.storageBlobDataContributor)
  scope: storage
  properties: {
    roleDefinitionId: roles.storageBlobDataContributor
    principalId: api.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource secretsAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, api.id, roles.keyVaultSecretsUser)
  scope: vault
  properties: {
    roleDefinitionId: roles.keyVaultSecretsUser
    principalId: api.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource cryptoAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, api.id, roles.keyVaultCryptoUser)
  scope: vault
  properties: {
    roleDefinitionId: roles.keyVaultCryptoUser
    principalId: api.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Outputs (CI and the operator checklist use them)
// ---------------------------------------------------------------------------------------------------------------

output apiName string = api.name
output apiDefaultHostName string = api.properties.defaultHostName
output apiPrincipalId string = api.identity.principalId
output containerRegistryLoginServer string = loginServer
output sqlServerName string = sql.name
output sqlServerFqdn string = sql.properties.fullyQualifiedDomainName
output elasticPoolName string = pool.name
output catalogDatabaseName string = catalog.name
output keyVaultName string = vault.name
output storageAccountName string = storage.name
