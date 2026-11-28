export const testnet = {
  id: 133,
  rpcUrl: process.env.HASHKEY_TESTNET_RPC_URL ?? 'https://testnet.hsk.xyz',
  nativeCurrency: 'HSK',
  // Official token table currently covers mainnet and Ethereum only.
  tokens: {}
} as const;
