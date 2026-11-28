import type { MarketSnapshot } from '../market-data/provider.js';
import type { Proposal } from '../strategies/proposal.js';

export interface TradingAgent {
  propose(snapshot: MarketSnapshot): Promise<Proposal>;
}

export const mockAgent: TradingAgent = {
  async propose({ symbol }) { return { action: 'hold', symbol, reason: 'Mock observation' }; }
};
