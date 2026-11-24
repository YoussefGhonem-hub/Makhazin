# syntax=docker/dockerfile:1
#
# Makhazin: the API and the PWA in one image, served from one origin per stamp (ADR 0002).
# Build from the repository root (the PWA needs design/tokens.css):
#
#   docker build -f deploy/api.Dockerfile -t makhazin-api .
#
# The container listens on 8080 as a non-root user. Configuration comes from environment variables
# (ConnectionStrings__Platform, Jwt__SigningKey, Hosting__Region, ...): see infra/main.bicep and docker-compose.yml.

# ---- 1. The Angular PWA: the production build (hashed bundles, the service worker) ----------------------------
FROM node:24-bookworm-slim AS web
WORKDIR /repo/src/frontend
COPY src/frontend/package.json src/frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY design/ /repo/design/
COPY src/frontend/ ./
RUN npm run build

# ---- 2. The API: a framework-dependent Release publish ----------------------------------------------------------
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS api
WORKDIR /repo/src/backend
COPY src/backend/global.json src/backend/Directory.Build.props src/backend/Directory.Packages.props ./
COPY src/backend/src/ src/
RUN --mount=type=cache,target=/root/.nuget/packages \
    dotnet restore src/Makhazin.Api/Makhazin.Api.csproj
RUN --mount=type=cache,target=/root/.nuget/packages \
    dotnet publish src/Makhazin.Api/Makhazin.Api.csproj -c Release --no-restore -o /app -p:UseAppHost=false

# ---- 3. The runtime: ASP.NET Core 10 (current patch release), non-root ------------------------------------------
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
# QuestPDF's bundled Skia library loads fontconfig on Linux. The fonts the print templates use (Noto Sans Arabic,
# Alexandria) are embedded in the Workspace module and registered at start-up with system fonts off (ADR 0005), so no
# font package is installed and PDFs look the same as on Windows. curl serves the health check.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libfontconfig1 curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=api /app ./
COPY --from=web /repo/src/frontend/dist/web/browser ./wwwroot

# Local state when no cloud storage is configured (docker compose): keys, files and .eml mail under one volume.
RUN mkdir -p /app/App_Data && chown -R "$APP_UID" /app/App_Data
ENV ASPNETCORE_HTTP_PORTS=8080 \
    ASPNETCORE_ENVIRONMENT=Production

USER $APP_UID
EXPOSE 8080

# /health answers once the start-up migrations and seeders are done (they run before the server listens).
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
    CMD curl -fsS http://localhost:8080/health || exit 1

ENTRYPOINT ["dotnet", "Makhazin.Api.dll"]
