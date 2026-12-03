import { createHash } from 'node:crypto';
import { getAddress, isAddress, zeroAddress, type Address } from 'viem';

type Principal = { scope: 'public' | 'analysis' } | { scope: 'wallet'; owner: Address };
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

function walletEntries(raw: string): [string, unknown][] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('MCP_WALLET_CREDENTIALS must contain a JSON object.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('MCP_WALLET_CREDENTIALS must map public wallet addresses to bearer credentials.');
  const entries = Object.entries(parsed);
  // JSON.parse discards repeated keys. Count separators outside quoted strings in this flat map.
  const separators = raw.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(token => token === ':').length ?? 0;
  if (separators !== entries.length) throw new Error('MCP_WALLET_CREDENTIALS contains duplicate keys or nested values.');
  return entries;
}

export function configureAccess(env: NodeJS.ProcessEnv) {
  const credentials = new Map<string, Principal>();
  const wallets = new Set<Address>();
  function add(token: unknown, principal: Principal) {
    if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token))
      throw new Error('MCP bearer credentials must be nonempty printable ASCII tokens without spaces.');
    const hash = digest(token);
    if (credentials.has(hash)) throw new Error('Each MCP bearer credential must be unique.');
    credentials.set(hash, principal);
  }
  if (env.MCP_BEARER_TOKEN) add(env.MCP_BEARER_TOKEN, { scope: 'analysis' });
  if (env.MCP_WALLET_CREDENTIALS !== undefined && env.MCP_WALLET_CREDENTIALS !== '') {
    for (const [address, token] of walletEntries(env.MCP_WALLET_CREDENTIALS)) {
      if (!isAddress(address) || address === zeroAddress) throw new Error('Invalid public wallet address in MCP_WALLET_CREDENTIALS.');
      const owner = getAddress(address);
      if (wallets.has(owner)) throw new Error('Duplicate wallet in MCP_WALLET_CREDENTIALS.');
      wallets.add(owner);
      add(token, { scope: 'wallet', owner });
    }
  }
  const access = env.MCP_ACCESS ?? (env.NODE_ENV === 'production' ? undefined : credentials.size ? 'bearer' : 'public');
  if (access !== 'public' && access !== 'bearer') throw new Error('Set MCP_ACCESS to public or bearer.');
  if (access === 'bearer' && !credentials.size) throw new Error('Set MCP_BEARER_TOKEN or MCP_WALLET_CREDENTIALS for bearer access.');
  if (access === 'public' && env.MCP_BEARER_TOKEN) throw new Error('MCP_ACCESS=public conflicts with a generic bearer token.');
  return (header: string | undefined): Principal | undefined => {
    if (header === undefined) return access === 'public' ? { scope: 'public' } : undefined;
    const match = /^Bearer ([\x21-\x7e]+)$/i.exec(header);
    return match ? credentials.get(digest(match[1])) : undefined;
  };
}
