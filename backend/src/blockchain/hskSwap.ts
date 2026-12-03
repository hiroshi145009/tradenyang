import { parseAbi } from 'viem';
import { mainnet } from './mainnet.js';

// Deployment evidence: docs/DEX_INTEGRATION.md. Oracle feeds: HashKey Chain / Tools / Oracle.
export const analysisConfig = {
  chain: mainnet,
  factory: '0x972cA9D1662F5e029cD18327D29026532E84c742',
  router: '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3',
  quoter: '0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD',
  pool: '0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC',
  base: { symbol: 'WHSK', address: mainnet.tokens.WHSK, feed: '0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b', heartbeat: 3600 },
  quote: { symbol: 'USDT', address: mainnet.tokens.USDT, feed: '0x823d7f90f7A3498DB6595886b6B5dC95E6B0B7f3', heartbeat: 86400 },
  fee: 3000, sizes: [1,5,10,50,100,500,1000,5000,10000], radius: 12
} as const;

export const abi = parseAbi([
  'function factory() view returns (address)',
  'function getPool(address,address,uint24) view returns (address)',
  'function token0() view returns (address)', 'function token1() view returns (address)',
  'function fee() view returns (uint24)', 'function tickSpacing() view returns (int24)',
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function ticks(int24) view returns (uint128,int128,uint256,uint256,int56,uint160,uint32,bool)',
  'function tickBitmap(int16) view returns (uint256)',
  'function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)',
  'function symbol() view returns (string)', 'function name() view returns (string)',
  'function allowance(address owner,address spender) view returns (uint256)',
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96) params) returns (uint256,uint160,uint32,uint256)'
]);
