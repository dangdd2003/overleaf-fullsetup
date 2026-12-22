#!/usr/bin/env bash
set -euo pipefail

# Always the CE set, whatever OVERLEAF_IS_SERVER_PRO says: the server-pro set's
# oauth id_1 index clashes with the sparse one the MCP module builds
environment="server-ce"

echo "Running migrations for $environment"
cd /overleaf/tools/migrations
/sbin/setuser www-data yarn run migrations migrate -t "$environment"
echo "Finished migrations"
