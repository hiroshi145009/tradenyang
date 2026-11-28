import type { Review } from '../risk/engine.js';

export interface DexAdapter {
  simulate(review: Extract<Review, { approved: true }>): Promise<{ mode: 'mock'; action: string }>;
}

export const mockDex: DexAdapter = {
  async simulate({ proposal }) { return { mode: 'mock', action: proposal.action }; }
};
