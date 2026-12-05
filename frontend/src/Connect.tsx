import { useState } from 'react';
import './connect.css';

declare const __LOCAL_MCP_URL__: string;
declare const __PUBLIC_MCP_URL__: string;

function CopyButton({ value, name }: { value: string; name: string }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage('복사됨');
    } catch {
      setMessage('텍스트를 선택해 직접 복사해 주세요.');
    }
  }
  const copied = message === '복사됨';
  return <span className="mcp-copy">
    <button type="button" className="mcp-copy-button" aria-label={name + ' 복사'} onClick={copy}>
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {copied ? <path d="m3.5 10 4.2 4.3L16.5 5.5" /> : <>
          <rect x="7" y="7" width="9" height="10" rx="1.6" />
          <path d="M5 13H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v1" />
        </>}
      </svg>
      {copied ? '복사됨' : '복사'}
    </button>
    <span role="status" className={copied ? 'sr-only' : 'mcp-copy-feedback'}>{message}</span>
  </span>;
}

const clientNames = ['Codex', 'Claude Code', 'Claude', 'ChatGPT', '기타 클라이언트'] as const;
type ClientName = (typeof clientNames)[number];
const clientDocs: Record<ClientName, string> = {
  Codex: 'https://developers.openai.com/codex/mcp/',
  'Claude Code': 'https://code.claude.com/docs/en/mcp',
  Claude: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
  ChatGPT: 'https://developers.openai.com/plugins/deploy/connect-chatgpt',
  '기타 클라이언트': 'https://modelcontextprotocol.io/docs/learn/architecture'
};
const hostedExample = 'https://<your-deployed-domain>/mcp';

export function Connect() {
  const [client, setClient] = useState<ClientName>('Codex');
  return <section className="content-section" id="connect" aria-labelledby="connect-heading">
    <div className="section-heading"><h2 id="connect-heading">MCP 연결 가이드</h2>
      <p>사용하는 AI를 선택해 매매냥이 MCP 서버를 등록하세요. 연결한 뒤에는 지원하는 체인과 도구, 지갑 조회 권한을 확인할 수 있습니다.</p></div>
    <div className="mcp-panel">
      <div className="mcp-clients" role="group" aria-label="AI 클라이언트">
        {clientNames.map(name => <button type="button" key={name} aria-pressed={name === client} onClick={() => setClient(name)}>{name}</button>)}
      </div>
      <ClientGuide key={client} client={client} publicUrl={__PUBLIC_MCP_URL__} localUrl={__LOCAL_MCP_URL__} />
    </div>
  </section>;
}

export function ClientGuide({ client, publicUrl, localUrl }: { client: ClientName; publicUrl: string; localUrl: string }) {
  const cli = client === 'Codex' || client === 'Claude Code';
  const hostedOnly = client === 'Claude' || client === 'ChatGPT';
  const exampleOnly = hostedOnly && !publicUrl;
  const endpoint = publicUrl || (hostedOnly ? hostedExample : localUrl);
  const endpointLabel = publicUrl ? '설정된 HTTPS 주소' : exampleOnly ? 'HTTPS 배포 주소 예시' : '로컬 개발 서버 주소';
  const command = (client === 'Codex' ? 'codex mcp add tradenyang --url ' : 'claude mcp add --transport http tradenyang ') + endpoint;
  const cliSetup = publicUrl ? '터미널에서 등록 명령을 실행해 HTTPS 서버를 추가하세요.' :
    <>프로젝트에서 <code>npm run backend</code>로 서버를 시작한 뒤 같은 컴퓨터에서 등록 명령을 실행하세요.</>;
  const instructions = {
    Codex: cliSetup,
    'Claude Code': cliSetup,
    Claude: '커넥터 설정에서 운영자가 제공한 공개 HTTPS 주소로 사용자 지정 웹 커넥터를 추가하세요. 워크스페이스에 따라 관리자 등록이 필요합니다.',
    ChatGPT: '사용자 지정 MCP 서버를 허용하는 워크스페이스에서 플러그인 설정에 공개 HTTPS 주소를 추가하세요. 공개 읽기 전용 서버나 호환되는 OAuth 게이트웨이가 필요합니다.',
    '기타 클라이언트': '전송 방식으로 Streamable HTTP를 선택하고 서버 주소를 입력한 다음 도구 목록을 확인하세요. 클라우드 클라이언트는 외부에서 접근 가능한 HTTPS 서버가 필요합니다.'
  };

  return <div className="mcp-guide">
    <div className="mcp-instructions">
      <h3>{client === '기타 클라이언트' ? 'Streamable HTTP 연결 방법' : client + ' 연결 방법'}</h3>
      <p>{instructions[client]}</p>
      <a className="mcp-doc-link" href={clientDocs[client]}>{client === '기타 클라이언트' ? 'MCP 공식 문서' : client + ' 공식 문서'}</a>
    </div>
    <div className="mcp-details">
      <div className="mcp-terminal">
        <div className="mcp-terminal-head">
          <span>{cli ? '터미널 등록 명령' : endpointLabel}</span>
          {!exampleOnly && <CopyButton value={cli ? command : endpoint} name={cli ? '등록 명령어' : 'MCP 주소'} />}
        </div>
        <div className="mcp-command">{cli && <span aria-hidden="true">$</span>}<code>{cli ? command : endpoint}</code></div>
      </div>
      {cli && <div className="mcp-endpoint">
        <span>{endpointLabel}</span><code>{endpoint}</code><CopyButton value={endpoint} name="MCP 주소" />
      </div>}
      {exampleOnly && <p className="mcp-availability">이 사이트에 공개 서버 주소가 아직 설정되지 않았습니다.</p>}
      {cli && publicUrl && <p className="mcp-availability">인증이 필요한 서버는 클라이언트에 Bearer 인증 정보를 설정하세요.</p>}
    </div>
  </div>;
}

const prompts = [
  ['지원 기능 확인', '지금 연결한 서버가 지원하는 체인과 DEX를 알려줘. 내 연결에서 지갑 잔액 조회와 거래 초안 준비도 가능한지 확인해 줘.'],
  ['유동성 풀 찾기', 'HSKSwap에서 예치 자산 가치가 큰 풀 10개를 찾아줘. 조회한 블록과 집계 범위도 알려줘.'],
  ['토큰 쌍 분석', 'HSKSwap에 USDT/USDC 풀이 있는지 찾고 수수료 티어별로 유동성을 분석해 줘.'],
  ['거래 견적 비교', '1,000 USDT를 WHSK로 교환할 때 같은 블록에서 수수료 티어별 예상 수령량을 비교해 줘. 슬리피지 0.5%를 허용한 최소 수령량도 알려줘.'],
  ['포트폴리오 구성', '1,000 USDT를 WHSK와 USDT로 나눠 보유하려고 해. 보수적인 배분 시나리오와 필요한 교환 수량을 알려줘.'],
  ['지갑 잔액 분석', '내 HashKey Chain 지갑의 WHSK와 USDT 잔액을 분석해 줘. 공개 지갑 주소를 먼저 물어봐 줘.', '인증된 연결 필요'],
  ['거래 초안 준비', 'HSKSwap의 WHSK/USDT 0.30% 풀에서 100 USDT를 WHSK로 바꾸는 거래 초안을 준비해 줘. 슬리피지 허용치는 0.5%야.', '지갑별 인증 필요'],
  ['초안 상태 확인', '내 거래 초안이 아직 유효한지 확인해 줘. 조회에 필요한 초안 ID를 먼저 물어봐 줘.', '지갑별 인증 필요'],
  ['공정 금고 상태', '공정 금고의 자격 단계와 현재 거래 한도를 알려줘. 거래가 제한돼 있다면 이유도 설명해 줘.', '읽기 전용 · get_agent_vault_status'],
  ['금고 예측 기록', '공정 금고의 최근 예측 10회를 보여줘. 각 회차의 하락·보합·상승 확률, 실제 결과와 기준 모델 대비 점수를 비교해 줘.', '읽기 전용 · get_agent_vault_rounds'],
  ['최근 거래 판단', '공정 에이전트가 왜 매수하지 않았어? 최근 기록에서 가격 괴리, 매매 신호, 위험 검사와 실제 전송 여부를 확인해 줘.', '읽기 전용 · get_agent_decision'],
  ['운용 아이디어 검토', '1,000 USDT로 반등할 때 분할 매수하고 싶어. 자동운용이 가능한 전략인지 확인하고, 거래당 한도와 위험 조건을 먼저 물어봐 줘.', '읽기 전용 · analyze_trade_intent']
];

export function ExamplePrompts() {
  return <section className="content-section" id="prompts" aria-labelledby="prompts-heading">
    <div className="section-heading"><h2 id="prompts-heading">예시 질문</h2><p>질문을 복사해 연결한 AI에 입력하세요. 공정 금고를 조회하려면 금고 도구를 지원하는 MCP 서버와 HashKey 메인넷에 배포된 금고 주소가 필요합니다.</p></div>
    <div className="mcp-prompts">{prompts.map(([name, prompt, access]) => <article className="mcp-prompt" key={name}>
      <header><h3>{name}</h3><CopyButton value={prompt} name={name + ' 질문'} /></header>
      <p>{prompt}</p>{access && <small>{access}</small>}
    </article>)}</div>
  </section>;
}
