import { Liquidity } from './Liquidity';

export function App() {
  return <>
    <header className="topbar">
      <div className="shell navrow">
        <a className="wordmark" href="#overview" aria-label="TradeNyang 개요">
          <img src="/nyang.svg" width="36" height="36" alt="" />TradeNyang
        </a>
        <nav aria-label="대시보드 바로가기">
          <a href="#overview">Overview</a>
          <a href="#explorer">Liquidity Explorer</a>
        </nav>
        <span className="network"><i aria-hidden="true" />HashKey Mainnet</span>
      </div>
    </header>
    <main className="shell">
      <section className="hero" id="overview">
        <div className="hero-copy">
          <div className="hero-name"><h1>TradeNyang</h1><span lang="ko">매매냥이</span></div>
          <p className="tagline" lang="en">Your Purr-fect AI Trading Agent.</p>
          <p className="intro" lang="en">An AI-powered onchain trading agent that hunts for optimal execution opportunities across decentralized exchanges.</p>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="target"><img src="/nyang.svg" width="125" height="125" alt="" /></div>
        </div>
      </section>
      <section id="explorer" aria-labelledby="explorer-heading"><Liquidity /></section>
      <footer className="site-footer"><span>TradeNyang · 매매냥이</span><span>에이전트 · Mock · 모의 실행　/　Vault · 배포 전</span></footer>
    </main>
  </>;
}
