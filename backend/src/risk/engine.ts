import type { Proposal } from '../strategies/proposal.js';

export type Review = { approved: true; proposal: Proposal } | { approved: false; reason: string };

export interface RiskEngine {
  review(proposal: Proposal): Review;
}

export const mockRisk: RiskEngine = {
  review(proposal) {
    return proposal.action === 'hold'
      ? { approved: true, proposal }
      : { approved: false, reason: 'Mock policy only permits holding' };
  }
};
