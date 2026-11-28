export const mainnet = {
  id: 177,
  rpcUrl: process.env.HASHKEY_MAINNET_RPC_URL ?? 'https://mainnet.hsk.xyz',
  nativeCurrency: 'HSK',
  // HashKey Chain Docs / Build on HSKChain / Token Contracts
  tokens: {
    WHSK: '0xB210D2120d57b758EE163cFfb43e73728c471Cf1',
    WETH: '0xefd4bC9afD210517803f293ABABd701CaeeCdfd0',
    USDT: '0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029',
    WBTC: '0x6119ca49a79f5825c8b345f8d7ac36b272565b14',
    USDC: '0x054ed45810DbBAb8B27668922D110669c9D88D0a'
  }
} as const;
