import Settings from '@overleaf/settings'

// Generated and persisted by server-ce/init_scripts/100_generate_mcp_secret.sh
const tokenEncryptionSecret = process.env.MCP_TOKEN_ENCRYPTION_SECRET || ''

if (Settings.mcpEncryptorOptions === undefined && tokenEncryptionSecret) {
  Settings.mcpEncryptorOptions = {
    cipherLabel: '2027.1-v3',
    cipherPasswords: {
      '2027.1-v3': tokenEncryptionSecret,
    },
  }
}
