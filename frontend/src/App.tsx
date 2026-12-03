import { Connect, ExamplePrompts } from './Connect';
import { PoolExplorer } from './PoolExplorer';

const workflow = [
  ['매매냥이 MCP 연결', 'Streamable HTTP를 지원하는 AI 클라이언트에 매매냥이 서버를 추가하세요.'],
  ['평소 쓰는 AI에 질문', '찾고 싶은 토큰 쌍이나 교환할 수량을 말해 보세요. 필요한 조건은 AI가 다시 묻습니다.'],
  ['분석 결과로 거래 준비', '견적의 조회 블록과 가격 충격을 확인하세요. 인증한 지갑은 만료 시간이 있는 거래 초안을 준비할 수 있습니다.']
];

export function App() {
  return <>
    <a href="#content" className="skip-link">본문으로 이동</a>
    <header className="topbar">
      <div className="shell navrow">
        <a className="wordmark" href="#overview" aria-label="매매냥이 개요">
          <img src="/nyang.svg" width="33" height="33" alt="" />TradeNyang
        </a>
        <nav aria-label="주요 메뉴">
          <a href="#explorer">유동성 풀 탐색</a><a href="#connect">AI 연결</a><a href="#prompts">예시 질문</a>
        </nav>
        <span className="network">HashKey 메인넷 <b>177</b></span>
      </div>
    </header>
    <main className="shell" id="content">
      <section className="hero" id="overview" aria-labelledby="hero-heading">
        <div className="hero-copy">
          <h1 id="hero-heading">TradeNyang <span>매매냥이</span></h1>
          <p className="tagline" lang="en">Your Purr-fect AI Trading Agent.</p>
          <p className="intro">평소 쓰는 AI로 온체인 유동성을 탐색하세요. 매매냥이가 HSKSwap의 풀과 거래 비용을 분석하고, 지갑별 거래 초안을 준비합니다.</p>
          <div className="hero-actions"><a className="button-primary" href="#connect">AI 연결하기</a>
            <a className="button-secondary" href="#explorer">풀 탐색하기</a></div>
        </div>
        <div className="hero-art" role="img" aria-label="매매냥이를 통해 AI 클라이언트와 HashKey Chain의 HSKSwap V3가 연결됩니다.">
          <div className="orbit orbit-outer" /><div className="orbit orbit-inner" />
          <div className="diagram-wire" />
          <div className="diagram-node source-node"><i aria-hidden="true" />AI 클라이언트</div>
          <div className="cat-node"><img src="/nyang.svg" width="112" height="112" alt="" /><span lang="ko">매매냥이</span></div>
          <div className="diagram-node pool-node"><i aria-hidden="true" />HSKSwap V3</div>
        </div>
      </section>
      <section className="how" aria-labelledby="how-heading">
        <h2 id="how-heading">이용 방법</h2>
        <ol>{workflow.map(([title, description]) => <li key={title}><h3>{title}</h3><p>{description}</p></li>)}</ol>
      </section>
      <section id="explorer" className="content-section" aria-labelledby="explorer-heading"><PoolExplorer /></section>
      <Connect /><ExamplePrompts />
      <section className="content-section roadmap" aria-label="포트폴리오와 거래 준비">
        <article><h2>포트폴리오 분석</h2><span className="planned">읽기 전용</span>
          <p>검증된 자산의 배분 시나리오를 비교하세요. 인증된 MCP 연결은 WHSK·USDT 지갑 잔액을 읽고, 최신 가격 피드가 있을 때 달러 가치를 계산합니다.</p>
          <p>과거 손익 분석과 유동성 공급(LP) 수익 최적화, 자동 리밸런싱은 개발 예정입니다.</p></article>
        <article><h2>거래 준비</h2><span className="planned">거래 초안</span>
          <p>지갑별 인증 정보로 만료 기한이 있는 거래 초안을 만들고 상태를 확인하세요. 현재 에이전트는 모의 실행만 제공합니다.</p>
          <p>최종 승인 화면, 지갑 서명, 실제 온체인 거래 실행은 개발 예정입니다.</p></article>
      </section>
    </main>
    <footer className="site-footer shell"><a className="wordmark" href="#overview"><img src="/nyang.svg" width="26" height="26" alt="" />TradeNyang</a>
      <span>HSKSwap V3 · HashKey Chain</span></footer>
  </>;
}
