import { lazy, Suspense } from 'react';
import { Connect, ExamplePrompts } from './Connect';
import { PoolExplorer } from './PoolExplorer';
import { VaultMonitor } from './VaultMonitor';
import { VaultPreflight } from './VaultPreflight';
import './vault.css';
const VaultReplay = lazy(() => import('./VaultReplay'));

function Wordmark() {
  return <a className="wordmark" href="#overview" aria-label="TradeNyang 매매냥이, 처음으로">
    <img src="/nyang.svg" width="32" height="32" alt="" />
    <span lang="en">TradeNyang</span>
  </a>;
}

function ConnectionDiagram() {
  return <figure className="connection-diagram" aria-label="AI 클라이언트가 매매냥이 MCP로 HSKSwap 풀을 조회하고, 금고 주소를 연결하면 공정 금고의 기록도 조회합니다.">
    <div className="connection-node">
      <span className="node-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="2.5" y="4.5" width="19" height="15" rx="2.5" /><path d="m7 9 3 3-3 3m6 0h4" /></svg></span>
      <span>AI 클라이언트</span>
    </div>
    <span className="connection-wire" aria-hidden="true" />
    <div className="connection-node main-node">
      <img src="/nyang.svg" alt="" width="68" height="68" />
      <span>TradeNyang MCP</span>
    </div>
    <span className="connection-wire" aria-hidden="true" />
    <div className="connection-node">
      <span className="node-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" /></svg></span>
      <span>풀 · 금고</span>
    </div>
  </figure>;
}

export function App() {
  return <>
    <a href="#content" className="skip-link">본문으로 이동</a>
    <header className="topbar">
      <div className="shell navrow">
        <Wordmark />
        <nav aria-label="주요 메뉴">
          <a href="#connect">MCP 연결</a><a href="#explorer">풀 탐색</a><a href="#vault">공정 금고</a><a href="#prompts">예시 질문</a>
        </nav>
        <span className="network">HashKey 메인넷 <b>177</b></span>
      </div>
    </header>
    <main id="content">
      <div className="hero-band">
        <section className="shell hero" id="overview" aria-labelledby="hero-heading">
          <div className="hero-copy">
            <p className="tagline" lang="en">Your Purr-fect AI Trading Agent.</p>
            <h1 id="hero-heading">온체인 분석과 예측 검증</h1>
            <p className="intro">HSKSwap 풀의 유동성과 교환 비용을 비교하세요. <a href="#vault"><u>공정 금고</u></a>는 매매냥이의 가격 예측을 채점해 거래 한도를 정합니다.</p>
            <div className="hero-actions">
              <a className="button-primary" href="#connect">MCP 연결하기</a>
              <a className="button-secondary" href="#explorer">풀 탐색하기</a>
            </div>
          </div>
          <ConnectionDiagram />
        </section>
      </div>
      <div className="shell workspace">
        <Connect />
        <ExamplePrompts />
        <section id="explorer" className="content-section" aria-labelledby="explorer-heading"><PoolExplorer /></section>
        <section className="content-section capabilities" aria-label="공정 금고, 검증 결과와 거래 준비">
          <article id="vault"><div className="capability-heading"><h2>공정 금고의 거래 자격 심사</h2><span>WHSK/USDT · 0.30%</span></div>
            <p>매매냥이는 풀과 참조 거래소의 가격 차이 등을 바탕으로 2시간마다 하락·보합·상승 확률을 예측합니다. 금고는 풀의 시간가중평균가격(TWAP)으로 결과를 판정하고, 과거 등락 빈도만 쓰는 기준 모델과 예측 점수를 비교합니다.</p>
            <p>기본 설정에서 건별 거래 한도는 심사 전 5%, 1차 통과 후 20%, 2차 통과 후 100%입니다. 누적 성적이 악화돼 정지 기준을 넘으면 위험을 줄이는 거래만 허용합니다. 금고 대시보드에서 거래 간격이나 일일 손실 한도를 바꾸려면 소유자 지갑 서명이 필요합니다.</p>
            <VaultMonitor /></article>
          <article><div className="capability-heading"><h2>과거 데이터 리플레이</h2><span>45일간의 풀 기록</span></div>
            <p>학습에서 제외한 204개 라운드에 같은 규칙을 적용했습니다. 매매냥이는 67번째 라운드에서 건별 한도 전부를 사용할 자격을 얻었고, 192번째에는 성적 저하로 위험을 늘리는 거래가 중지됐습니다.</p>
            <p>금고와 에이전트는 로컬 체인과 HashKey 메인넷 포크에서 검증했습니다. 해커톤 제출 시점에는 금고를 메인넷에 배포하기 전이었습니다.</p>
            <Suspense fallback={<p role="status">과거 검증 기록 조회 중…</p>}><VaultReplay /></Suspense>
            <a className="mcp-doc-link" href="https://github.com/hiroshi145009/tradenyang/blob/7c6e4eb/vault/docs/OVERVIEW.md#과거-기록으로-검증한-결과">한국어 검증 기록</a>
            {' · '}<a className="mcp-doc-link" href="https://github.com/hiroshi145009/tradenyang/blob/7c6e4eb/vault/docs/index.html">대시보드 소스</a>
            {' · '}<a className="mcp-doc-link" href="https://github.com/hiroshi145009/tradenyang/blob/7c6e4eb/vault/docs/data/replay.json">라운드별 데이터</a></article>
          <VaultPreflight />
          <article><div className="capability-heading"><h2>포트폴리오 분석</h2><span>읽기 전용</span></div>
            <p>예산과 위험 성향을 알려주면 WHSK와 USDT의 배분 시나리오를 비교할 수 있습니다. 인증된 MCP에서는 지갑의 두 자산 잔액을 조회하고, 유효한 가격 피드가 있을 때 달러 가치와 비중을 계산합니다.</p>
            <p>과거 손익 분석과 유동성 공급(LP) 수익 최적화, 자동 리밸런싱은 개발 예정입니다.</p></article>
          <article><div className="capability-heading"><h2>거래 준비</h2><span>거래 초안</span></div>
            <p>지갑별 인증 정보로 만료 기한이 있는 거래 초안을 만들고 상태를 확인하세요. WHSK/USDT 0.30% 풀의 견적, 지갑 잔액, 라우터 승인 한도와 가격 충격을 확인합니다.</p>
            <p>대화에서 준비한 초안은 모의 실행까지 지원합니다. 초안의 최종 승인 화면과 지갑 서명은 개발 예정입니다. 공정 금고의 에이전트는 별도로 금고가 허용한 범위에서 HSKSwap 주문을 실행하도록 구현했습니다.</p></article>
        </section>
      </div>
    </main>
    <footer className="site-footer"><div className="shell footer-row">
      <Wordmark /><span>HSK Chain Horizon Hackathon · 트랙 1 <i aria-hidden="true">/</i> <a href="https://github.com/hiroshi145009/tradenyang">GitHub 저장소</a></span>
    </div></footer>
  </>;
}
