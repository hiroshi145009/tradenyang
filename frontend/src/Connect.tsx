import { useState } from 'react';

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
  return <span className="copy-action">
    <button type="button" className="copy-button" aria-label={name + ' 복사'} onClick={copy}>
      {message === '복사됨' ? '복사됨' : '복사'}
    </button>
    <span role="status" className={message === '복사됨' ? 'sr-only' : 'copy-feedback'}>{message}</span>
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
    <div className="section-heading"><h2 id="connect-heading">AI 연결하기</h2>
      <p>평소 사용하는 AI에서 매매냥이 MCP 서버를 연결하세요.</p></div>
    <div className="connect-panel">
      <div className="client-choices" role="group" aria-label="AI 클라이언트">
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
  const cliSetup = publicUrl ? '터미널에서 다음 명령으로 HTTPS 서버를 등록하세요.' :
    'npm run backend로 서버를 시작한 다음, 같은 컴퓨터의 터미널에서 아래 등록 명령을 실행하세요.';
  const instructions: Record<ClientName, string> = {
    Codex: cliSetup,
    'Claude Code': cliSetup,
    Claude: '커넥터 설정에서 운영자가 제공한 공개 HTTPS 주소로 사용자 지정 웹 커넥터를 추가하세요. 워크스페이스에 따라 관리자 등록이 필요합니다.',
    ChatGPT: '사용자 지정 MCP 서버를 허용하는 워크스페이스에서 플러그인 설정에 공개 HTTPS 주소를 추가하세요. 공개 읽기 전용 서버나 호환되는 OAuth 게이트웨이가 필요합니다.',
    '기타 클라이언트': '전송 방식으로 Streamable HTTP를 선택하고 서버 주소를 입력한 다음 도구 목록을 확인하세요. 클라우드 클라이언트는 외부에서 접근 가능한 HTTPS 서버가 필요합니다.'
  };

  return <div className="client-guide">
    <h3>{client === '기타 클라이언트' ? 'Streamable HTTP 연결 방법' : client + ' 연결 방법'}</h3>
    <p>{instructions[client]}</p>
    <div className="endpoint-label">{endpointLabel}</div>
    <div className="code-row"><code>{endpoint}</code>{!exampleOnly && <CopyButton value={endpoint} name="MCP 주소" />}</div>
    {cli && <div className="code-row command"><code>{command}</code><CopyButton value={command} name="등록 명령어" /></div>}
    {exampleOnly && <p className="availability">이 사이트에 공개 서버 주소가 아직 설정되지 않았습니다.</p>}
    {cli && publicUrl && <p className="availability">인증이 필요한 서버는 클라이언트에 Bearer 인증 정보를 설정하세요.</p>}
    <a className="doc-link" href={clientDocs[client]}>{client === '기타 클라이언트' ? 'MCP 공식 문서' : client + ' 공식 문서'}</a>
  </div>;
}

const prompts = [
  ['유동성 풀 찾기', 'HashKey Chain에서 유동성이 가장 높은 HSKSwap 풀 10개를 알려줘.'],
  ['토큰 쌍 분석', 'HSKSwap에 USDT/USDC 풀이 있는지 찾고 수수료 티어별로 유동성을 분석해 줘.'],
  ['거래 견적 비교', 'HashKey Chain에서 1,000 USDT를 WHSK로 교환할 때, 슬리피지 허용치 50 bps를 적용한 예상 수령량을 알려줘.'],
  ['포트폴리오 구성', 'HashKey Chain에서 1,000 USDT로 보수적인 포트폴리오 시나리오를 만들어 줘.'],
  ['지갑 잔액 분석', '내 HashKey Chain 지갑의 WHSK와 USDT 잔액을 분석해 줘. 공개 지갑 주소를 먼저 물어봐 줘.', '인증된 연결 필요'],
  ['거래 초안 준비', 'HashKey Chain의 HSKSwap V3에서 100 USDT를 WHSK로 바꾸는 거래 초안을 준비해 줘. 슬리피지 허용치는 50 bps야.', '지갑별 인증 필요']
];

export function ExamplePrompts() {
  return <section className="content-section" id="prompts" aria-labelledby="prompts-heading">
    <div className="section-heading"><h2 id="prompts-heading">AI에 물어보기</h2><p>질문을 복사해 매매냥이와 연결한 AI에 입력하세요.</p></div>
    <div className="prompts">{prompts.map(([name, prompt, access]) => <article className="prompt" key={name}>
      <h3>{name}</h3>{access && <small>{access}</small>}<p>{prompt}</p><CopyButton value={prompt} name={name + ' 질문'} />
    </article>)}</div>
  </section>;
}
