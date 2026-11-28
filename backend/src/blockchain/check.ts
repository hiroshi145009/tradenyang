import { createPublicClient, http } from 'viem';
import { mainnet } from './mainnet.js';
import { testnet } from './testnet.js';

await Promise.all([testnet, mainnet].map(async (network) => {
  try {
    const client = createPublicClient({ transport: http(network.rpcUrl, { timeout: 10000, retryCount: 0 }) });
    const id = await client.getChainId();
    if (id !== network.id) throw new Error('Unexpected chain ID ' + id);
    const block = await client.getBlockNumber();
    console.log('Chain', id, 'block', block.toString());
  } catch (error) {
    // RPC errors may contain credential-bearing URLs.
    console.error('Chain', network.id, 'read failed:', error instanceof Error ? error.name : 'unknown error');
    process.exitCode = 1;
  }
}));
