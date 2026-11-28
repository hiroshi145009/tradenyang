export interface MarketSnapshot {
  source: 'mock';
  symbol: string;
}

export interface MarketDataProvider {
  snapshot(): Promise<MarketSnapshot>;
}

export const mockMarketData: MarketDataProvider = {
  async snapshot() { return { source: 'mock', symbol: 'HSK' }; }
};
