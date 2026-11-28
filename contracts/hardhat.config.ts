import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'hardhat/config';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const require = createRequire(import.meta.url);

export default defineConfig({
  solidity: { version: '0.8.28', path: require.resolve('solc/soljson.js') },
  networks: {
    hashkeyTestnet: { type: 'http', chainId: 133, url: process.env.HASHKEY_TESTNET_RPC_URL ?? 'https://testnet.hsk.xyz', accounts: [] },
    hashkeyMainnet: { type: 'http', chainId: 177, url: process.env.HASHKEY_MAINNET_RPC_URL ?? 'https://mainnet.hsk.xyz', accounts: [] }
  }
});
