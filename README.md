# TradeNyang (매매냥이)

*Your Purr-fect AI Trading Agent.*

처음 방문하셨다면 실제 견적 예시로 매매냥이 사용법을 살펴보세요. [프로젝트 소개와 첫 견적 조회](docs/PROJECT_OVERVIEW.md)

한국어 대시보드나 평소 사용하는 AI에서 HashKey 메인넷의 HSKSwap V3 풀을 검색하고 거래 비용을 비교할 수 있다. 토큰 주소와 수수료 티어는 Factory에서 검증한다. 대시보드와 Streamable HTTP MCP는 같은 viem Public Client와 QuoterV2를 사용한다. 포트폴리오와 거래 초안에는 별도의 자산·위험 정책을 적용하며, 실행 어댑터는 모의 실행을 제공한다.

## 온체인 금고 Gongjeong (`vault/`)

`vault/` 폴더에는 에이전트에게 거래 권한을 통계로 심사해서 주고 회수하는 금고 컨트랙트(`QCVault.sol`), 에이전트, 배포 스크립트, 실제 HSKSwap 풀 45일 기록으로 한 검증이 들어 있다. 이 MCP 서버의 `get_agent_vault_status`, `get_agent_vault_rounds` 도구가 이 금고를 읽는다. 금고 주소는 `QC_VAULT_ADDRESS`로 지정한다. 한국어 설명은 [vault/docs/OVERVIEW.md](vault/docs/OVERVIEW.md)에 있다.

| 이름 | 용도 |
|---|---|
| `get_agent_vault_status` | 에이전트의 자격 단계, 예측 성적(평균 점수 차와 t 통계량), 다음 심사 조건, 현재 거래 한도, 금고 가치, 지금 위험을 늘리는 거래를 할 수 없는 이유 |
| `get_agent_vault_rounds` | 최근 라운드별 예측 확률, 기준선, 결과, 점수 차 (최신순) |

```powershell
cd vault
npm.cmd ci
forge test
```

## Windows에서 시작하기

Node.js 22.16.0, npm 10.9.2 기준. [GitHub 저장소](https://github.com/hiroshi145009/tradenyang)를 처음 받는 경우 아래 명령으로 복제한다. 기존 체크아웃은 그대로 사용할 수 있다.

```powershell
git clone https://github.com/hiroshi145009/tradenyang.git
cd tradenyang
```

저장소 루트에서 PowerShell을 열고 실행한다. Windows에서 프로젝트 폴더를 옮겼다면 `npm.cmd ci`가 새 경로에 워크스페이스 링크를 다시 만든다.

```powershell
npm.cmd ci
npm.cmd run frontend
```

Vite가 표시하는 로컬 주소(기본 http://127.0.0.1:5173)를 연다. 다른 터미널에서 같은 폴더로 이동해 API를 실행한다.

```powershell
npm.cmd run backend
```

별도 터미널에서 상태를 확인한다. `/health`의 `mode=mock`은 기존 모의 실행 모듈을 가리킨다. 메인넷 RPC 가용성은 실제 분석 호출로 확인한다.

```powershell
Invoke-RestMethod http://127.0.0.1:3001/health
```

## AI 클라이언트 연결

백엔드를 실행하면 같은 프로세스가 `http://127.0.0.1:3001/mcp`를 제공한다. 로컬에서 아래 둘 중 사용하는 클라이언트의 명령을 실행한다.

```powershell
codex mcp add tradenyang --url http://127.0.0.1:3001/mcp
```

```powershell
claude mcp add --transport http tradenyang http://127.0.0.1:3001/mcp
```

새 대화에서 `/mcp`로 서버를 확인하고 아래 데모 질문을 입력한다. 다른 MCP 클라이언트에서는 전송 방식을 **Streamable HTTP**로 선택하고 같은 URL을 등록한다. [Codex MCP](https://developers.openai.com/codex/mcp/) · [Claude Code MCP](https://code.claude.com/docs/en/mcp)

클라우드 클라이언트에는 서비스 측에서 접근할 수 있는 주소가 필요하다. Claude에서는 워크스페이스가 허용하는 경우 Connectors에서 사용자 정의 커넥터를 추가한다. ChatGPT에서는 해당 계정에 사용자 정의 MCP 등록이 허용된 경우 Plugins에서 서버를 추가하고 도구 목록을 확인한다. 아래 배포 예시는 HTTPS 주소를 확보한 뒤 적용한다. 호스팅된 클라이언트에는 공개 읽기 전용 모드 또는 클라이언트가 지원하는 인증 방식이 필요하다. [Claude 연결 및 네트워크 요건](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) · [ChatGPT 연결 및 테스트](https://developers.openai.com/plugins/deploy/connect-chatgpt)

### MCP 도구

| 이름 | 용도 |
|---|---|
| `get_capabilities` | 지원 체인·DEX, 풀 탐색 범위, 심사된 포트폴리오 자산과 현재 연결의 권한 조회 |
| `discover_pools` | Factory 등록 풀을 이름·심볼·주소·페어로 검색. 활동·수수료 필터, 페이지, 유동성·거래량·생성 블록 정렬 및 집계 범위 표시 |
| `analyze_pool` | 풀 주소로 swap 또는 LP 관점의 유동성·틱 분포·위험 및 데이터 가용성 분석 |
| `compare_swap_quotes` | 같은 블록에서 같은 페어의 직접 풀들을 QuoterV2로 비교. 입력 전량에 대한 견적을 예상 수령량 순으로 정렬하고 실패한 티어를 별도 표시. 허용 슬리피지를 지정하면 최소 수령량도 계산 |
| `plan_portfolio` | WHSK·USDT 예산의 보수·균형·성장 시나리오. 투자 목적·예산 등 빠진 조건을 질문한다. LP 수익 자료가 부족하면 후보 없음으로 응답 |
| `analyze_wallet_portfolio` | 인증된 MCP에서 공개 주소의 두 토큰 잔액·집중도 조회. 모든 보유 토큰의 USD 피드가 유효할 때만 지원 자산 합계·비중을 반환. 매입원가·거래 이력·손익은 미지원 |
| `prepare_trade` | 지갑별 자격 증명을 가진 요청에서 선택 경로, 양방향 토큰, 수량, 허용 슬리피지, 잔액과 Router allowance를 확인한 뒤 거래 초안 생성 |
| `get_trade_status` | 같은 지갑 자격 증명으로 초안 ID를 조회해 `PREPARED` 또는 `EXPIRED` 확인. 다른 소유자와 기록이 없는 ID는 `NOT_FOUND` |

보수 시나리오는 USDT를 유지한다. 균형·성장 시나리오는 WHSK 예산 비중 30%·60%에서 시작해 위험 성향·기간·유동성 선호로 제한한다. 교환이 필요하면 직접 풀을 비교해 수수료 포함 가격 충격이 1%를 넘거나 입력 수량이 풀의 해당 토큰 잔액의 1%를 넘는 후보를 제외한다. 남은 후보 중 예상 수령량이 가장 큰 경로를 표시한다. 예산 배분은 시나리오이며 최대 손실을 보장하지 않는다.

초안 정책은 허용 슬리피지 최대 100 bps, 수수료 포함 가격 충격 최대 1%, 입력 토큰 풀 잔액의 최대 1%다. 수량 한도와 별도로 실제 Quoter의 전량 입력 견적과 0보다 큰 최소 수령량을 요구한다. 만료 시점은 견적 후 60초와 블록 시각 후 120초 중 이른 쪽이다. 초안은 단일 프로세스 메모리에 최대 1,024개 보관하며 재시작하면 사라진다. 아직 승인 페이지와 지갑 서명이 없어 모든 초안은 자산 이동 전에 종료된다.

수량은 사람이 읽는 토큰 단위의 십진 문자열로 입력한다. 예를 들어 `"1000"`은 USDT 1,000개다. `50` bps는 0.5%이며 사용자 허용치다. 블록 시점의 가격 충격, 이후 체결에서 발생할 슬리피지, 가스 비용은 각각 다른 값이다. WHSK와 네이티브 HSK는 별도 자산이다. 미확인 APY·24시간 거래량·가스 차감 후 순수령량은 추정하지 않는다.

### 해커톤 데모

1. “HashKey Chain에서 HSKSwap 풀을 유동성 순으로 10개 보여줘. TVL을 모르는 풀은 어떤 기준으로 정렬했어?”
2. “HSKSwap의 WETH/USDT 풀을 찾아서 0.01 WETH를 팔 때 예상 수령량과 가격 충격을 알려줘.”
3. “HashKey Chain에서 USDC.e 1개를 WHSK로 바꿀 때 수수료 티어별 견적을 비교해 줘.”
4. “WHSK/USDT 풀에서 1,000 USDT의 견적과 50 bps 허용 시 최소 수령량을 알려줘.”
5. “HashKey Chain에서 1,000 USDT로 보수적인 포트폴리오를 제안해 줘.”
6. 지갑별 자격 증명을 구성한 인스턴스에서 “HashKey Chain에서 100 USDT를 WHSK로 바꾸는 초안을 준비해 줘. 허용 슬리피지는 50 bps야.”라고 요청한다. 같은 연결에서 초안 ID로 상태를 확인할 수 있다.

2026-12-03 KST, 로컬 서버를 연결한 공식 SDK와 Codex CLI에서 체인 177, 블록 `30943148`을 확인했다. 당시 Quoter의 1,000 USDT 예상 수령량은 `12372.002533180609894386 WHSK`, 50 bps 최소 수령량은 `12310.142520514706844914 WHSK`였다. HSK/USD 피드는 만료되어 TVL이 비어 있었다. 이 수치는 해당 블록의 재현 기록이다. [검증 블록](https://hsk.blockscout.com/block/30943148)

별도 AI 계정 없이도 백엔드를 실행한 상태에서 공식 MCP SDK 클라이언트로 도구 목록과 메인넷 호출을 재현할 수 있다.

```powershell
npm.cmd run mcp:demo -w backend
```

### HTTPS 배포

Node.js 호스트에 저장소를 설치하고 다음 명령으로 실행한다. 아래의 `example.org`는 배포 형식을 설명하는 예시다. 실제 소유한 도메인과 유효한 TLS 인증서가 필요하다.

```powershell
npm.cmd ci
npm.cmd run build -w backend
$env:NODE_ENV = 'production'
$env:MCP_ACCESS = 'public'
$env:MCP_PUBLIC_ORIGIN = 'https://tradenyang.example.org'
npm.cmd start -w backend
```

TLS를 종료하는 리버스 프록시가 공개 Host를 보존하고 `/mcp`를 백엔드에 전달하도록 설정한다. 대시보드까지 호스팅하려면 `/api/pools`, `/api/pools/*`, `/api/liquidity/*`도 전달하고 `npm.cmd run build -w frontend`의 `frontend/dist`를 같은 사이트에서 제공한다. `VITE_MCP_PUBLIC_URL`에 검증된 HTTPS MCP URL을 넣고 프런트엔드를 다시 빌드하면 연결 안내에 반영된다. `MCP_ALLOWED_ORIGINS`에는 꼭 필요한 브라우저 origin만 쉼표로 구분해 추가한다. 프록시 뒤에서는 여러 사용자 요청이 같은 소켓 주소의 호출 한도를 공유할 수 있다.

MCP 접근을 제한하려면 `MCP_ACCESS=bearer`와 서버 환경 변수 `MCP_BEARER_TOKEN`을 사용한다. MCP 인증과 호출 제한은 `/mcp`에 적용된다. 대시보드용 `/api/pools`, `/api/pools/*`, `/api/liquidity/*`와 `/health`는 공개 경로이므로 서비스 전체를 비공개로 운영할 경우 프록시에서도 접근을 제한한다. Codex에서는 bearer 값을 클라이언트의 로컬 환경 변수에 설정하고 `--bearer-token-env-var MCP_BEARER_TOKEN`을 등록 명령에 추가한다. 호스팅된 클라이언트의 OAuth 흐름은 별도 통합이 필요하다. bearer 토큰은 서버 및 클라이언트 환경 변수에만 둔다. `MCP_URL`로 SDK 데모의 대상 주소를 지정할 수 있다.

지갑별 초안을 활성화하려면 운영자가 지갑 소유 관계를 별도로 확인하고, 서버 비밀 환경 변수 `MCP_WALLET_CREDENTIALS`에 JSON 객체 `{"<확인한 공개 주소>":"<그 사용자 전용 bearer 값>"}`를 제공한다. 지갑별 값은 서로 달라야 한다. 해당 클라이언트는 자기 bearer 값만 보낸다. `MCP_ACCESS=public`에서도 지갑별 헤더를 보낸 요청에만 초안 도구가 표시된다. 공용 분석 토큰은 `bearer` 모드에서 쓴다. 지갑 서명으로 소유권을 확인하는 웹 로그인은 후속 작업이다.

### 배포와 실행 범위

현재 검증한 주소는 로컬 개발 서버다. 공개 HTTPS 배포 및 호스팅된 Claude·ChatGPT에서의 실연결, 온체인 주문 제출·영수증 추적, 자체 컨트랙트 배포는 후속 단계다. 외부 체인, 브리지, DODO 경로와 가스비 차감 후 최적 경로 비교도 지원 범위 밖이다.

## HSKSwap 유동성 분석

두 개발 서버를 실행하고 [로컬 대시보드](http://127.0.0.1:5173)를 연다. **유동성 풀 탐색**에서 토큰 또는 페어를 검색하고 **분석**을 선택한다. 선택한 풀의 틱 분포·규모별 견적을 읽고, 거래 예상 견적에서 입력 토큰과 수량을 바꿀 수 있다. 풀 목록은 최대 60초간 공유하며 상세 스냅샷의 기본 캐시는 15초다. 상세 화면의 새로고침으로 최근 블록을 다시 조회한다.

| GET 경로 (기본 http://127.0.0.1:3001) | 결과 |
|---|---|
| `/api/pools?search=WETH&sortBy=liquidity&page=1&limit=10` | 검증된 목록과 블록·출처·전체 건수·정렬 근거. `tokenA`, `tokenB`, `feeTier`, `activity` 필터 및 `newest`, `fee`, `pricedReserves`, `volume24h` 정렬 지원 |
| `/api/pools/{poolAddress}/analysis` | 선택한 풀의 온체인 상태·시장 깊이·분포와 별도 집계 블록의 24시간 지표 |
| `/api/pools/{poolAddress}/quote?tokenIn=WETH&amountIn=0.01` | 해당 직접 풀의 정확 입력 Quoter 견적. `tokenIn`에는 주소도 가능하며 `slippageToleranceBps`는 선택 입력 |
| `/api/liquidity/pool` | 가격, 토큰 주소·잔액, 활성 L, 수수료·틱, 오라클 상태와 TVL |
| `/api/liquidity/depth` | 양방향 9개 규모별 입력·출력, 평균가, 충격, 초기화 틱 통과 수와 최종 가격 |
| `/api/liquidity/distribution` | 현재 틱 주변의 구간별 가격과 활성 L |

RPC는 루트 환경 변수 `HASHKEY_MAINNET_RPC_URL`로 변경한다. 기본 페어·수수료·Factory·Quoter·주문 크기·분포 범위는 `backend/src/blockchain/hskSwap.ts`에 모았다. USD 피드가 유효기간을 넘기면 해당 평가를 생략한다. [실측 결과와 계산식](docs/LIQUIDITY_ANALYSIS.md)

두 토큰 모두의 검증된 USD 가격이 있을 때만 전체 TVL을 표시한다. 기본 정렬에서 TVL을 모르는 풀은 가격이 확인된 준비금의 합계 순으로 이어지며, 이 합계는 하한이다. 24시간 거래량은 고정 블록 두 개 사이의 Subgraph 누적 토큰 거래량 차이다. 거래가 있었고 당시 USD 가치를 검증할 수 없으면 토큰 단위 거래량만 제공한다. APY, 체결 시점의 슬리피지 및 멀티홉 경로 계산은 지원하지 않는다. [메인넷 검증 및 실측 예](docs/DEX_INTEGRATION.md)

## 빌드와 테스트

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run rpc:check
```

개별 실행은 `npm.cmd run build -w frontend`, `npm.cmd test -w backend`, `npm.cmd run build -w contracts`, `npm.cmd test -w contracts` 형식이다. Solidity 테스트는 로컬 시뮬레이터에서 실행한다. RPC 검사는 각 네트워크의 체인 ID와 최신 블록을 조회한다.

기본 설정은 키 없이 동작한다. 포트나 RPC를 변경하려면 루트에서 `Copy-Item .env.example .env`를 한 번 실행하고 값을 편집한다. OPENAI_API_KEY와 DEV_WALLET_ADDRESS는 향후 연동용 예약 항목이다. 프런트엔드에는 서버 환경 변수를 전달하지 않는다.

[시스템 구조](docs/ARCHITECTURE.md) · [DEX 검증 기록](docs/DEX_INTEGRATION.md) · [참가 조건](docs/HACKATHON_REQUIREMENTS.md)
