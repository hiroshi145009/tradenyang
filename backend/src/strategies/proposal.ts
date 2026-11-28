export interface Proposal {
  action: 'hold' | 'rebalance';
  symbol: string;
  reason: string;
}
