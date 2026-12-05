import { defineConfig, loadEnv } from 'vite';
import { analysisConfig } from '../backend/src/blockchain/hskSwap';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', ['PORT', 'VITE_MCP_PUBLIC_URL']);
  const api = new URL('http://127.0.0.1');
  const port = process.env.PORT || env.PORT || '3001';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('Invalid backend PORT');
  api.port = port;

  let endpoint = process.env.VITE_MCP_PUBLIC_URL || env.VITE_MCP_PUBLIC_URL || '';
  if (endpoint) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !/^\/(?:[a-zA-Z0-9_-]+\/)*mcp$/.test(url.pathname)) {
      throw Error('VITE_MCP_PUBLIC_URL must be an HTTPS MCP endpoint without credentials or query parameters');
    }
    endpoint = url.href;
  }
  return {
    define: {
      __LOCAL_MCP_URL__: JSON.stringify(new URL('/mcp', api).href),
      __PUBLIC_MCP_URL__: JSON.stringify(endpoint),
      __VAULT_MARKET__: JSON.stringify({ chainId: analysisConfig.chain.id, poolAddress: analysisConfig.pool,
        feeTier: analysisConfig.fee, WHSK: analysisConfig.base.address, USDT: analysisConfig.quote.address })
    },
    server: { proxy: { '/api': api.origin } }
  };
});
