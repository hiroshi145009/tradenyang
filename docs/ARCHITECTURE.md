# 시스템 구조

브라우저는 Node HTTP 서버의 `/api/pools`에서 풀을 검색하고 `/api/pools/{주소}/analysis`와 `/quote`에서 상세 분석과 견적을 조회한다. 기존 `/api/liquidity/{pool,depth,distribution}`은 WHSK/USDT 기본 풀을 제공한다. AI 클라이언트는 같은 서버의 `/mcp`에서 공식 SDK의 Streamable HTTP 전송을 사용한다. 브라우저와 MCP가 같은 카탈로그·스냅샷·Quoter 계산을 사용한다.

| 백엔드 모듈 | 현재 책임 |
|---|---|
| market-data | Mock 관측값 공급 및 독립적인 메인넷 유동성 스냅샷 수집·계산 |
| mcp | 요청별 SDK 서버, 접근 제어, 도구 스키마, 입력 명확화, 결과와 오류 직렬화 |
| strategies | Proposal 타입 및 지원 자산·예산·위험 조건별 읽기 전용 포트폴리오 시나리오 |
| agents | TradingAgent가 관측값으로 hold 제안 생성. 추후 OpenAI 구현 교체 지점 |
| risk | 기존 RiskEngine은 모의 hold를 검토하고, 거래 초안 정책은 별도로 수량·유동성·가격 충격·최소 수령량·잔액을 검사 |
| execution | 기존 DexAdapter의 모의 실행 및 인증 지갑별 거래 초안 보관·만료 |
| blockchain | 네트워크별 토큰, HSKSwap 배포·오라클·분석 설정, 읽기용 ABI |

모의 에이전트 경로는 관측 → 제안 → 리스크 검토 → 모의 실행으로 이어진다. 거래 초안은 인증 주체 확인 → 블록 고정 견적·잔액·allowance 읽기 → 리스크 검토 → 메모리 보관 순서다. 같은 지갑·블록·조건의 재시도에는 활성 초안 ID를 다시 반환한다. 서버에는 서명·주문 제출 엔드포인트나 백그라운드 주문 작업이 없다.

고정 블록의 Factory 등록, 연결된 컨트랙트, 토큰 순서와 decimals를 확인한 다음 잔액·오라클·틱·견적을 읽고 블록 해시를 대조한다. 깊이표·분포는 필요한 요청만 계산한다. 지갑별 잔액은 인증된 MCP가 요청 시 읽으며 공유하는 시장 스냅샷에 보관하지 않는다. 거래 규모는 십진 문자열로 받고 최소 수령량은 출력 토큰의 최소 단위에서 내림한다.

`hsk-index.ts`는 Subgraph와 Factory의 `PoolCreated` 이력을 페이지별로 읽는다. Factory 이력의 최근 구간은 RPC 로그로 이어 붙이고, 다음 갱신 때는 이전 블록 해시를 확인한 뒤 새 이벤트만 추가한다. `hsk-catalog.ts`가 중복 주소를 합치고 같은 블록의 `Factory.getPool`로 등록을 확인한다. 목록 계산은 동시 요청끼리 공유하며 최대 60초간 캐시한다. Subgraph만 응답하면 전체 범위 검증을 부분 상태로 표시하고, Factory만 응답하면 과거 거래량이 비어 있는 목록을 반환한다.

`direct-quotes.ts`는 입력·출력 토큰의 주소가 같은 직접 풀만 골라 한 블록에서 수수료 티어별로 요청을 시뮬레이션한다. 예상 수령량은 출력 토큰의 정수 최소 단위로 비교한다. 실패한 경로와 성공한 경로를 구분한다. 카탈로그 장애 시 기존에 검증된 기본 페어의 견적만 부분 범위로 제공한다. 포트폴리오 후보와 초안의 허용 토큰은 별도 정책에서 주소로 관리한다.

HTTPS는 앞단 프록시가 담당한다. `/mcp`는 세션 ID를 발급하지 않는 stateless 전송이다. HTTP POST마다 origin·Host·인증·호출 한도를 확인하고 요청별 서버를 닫는다. AI 클라이언트는 도구 결과의 `NEEDS_CLARIFICATION`을 자연어 질문으로 전달한다.

contracts는 독립 workspace이며 로컬 Solidity 예제로 도구 체인만 검사한다. 현재 단일 풀 견적은 기존 Quoter로 충분하다. 서명 거래를 도입할 때 직접 Router를 호출하면 추가 자금 보관·승인 표면이 작다. 전용 실행 컨트랙트는 온체인 정책과 이벤트를 제공할 수 있으나 Router 허용 목록, 승인 범위, 만료와 최소 수령량을 별도로 검증·감사해야 한다. 자체 컨트랙트의 배포 여부와 해커톤 요건은 별도로 추적한다. [참가 조건](HACKATHON_REQUIREMENTS.md)

## 온체인 금고와 에이전트 (`vault/`)

거래 실행과 리스크 통제는 `vault/`의 금고 컨트랙트 `QCVault`가 맡는다. 에이전트는 2시간마다 WHSK/USDT 풀의 하락·보합·상승 확률을 금고에 제출하고, 금고는 만기 시각의 풀 TWAP으로 결과를 확정해 Brier 점수로 채점한다. 금고는 단측 t 검정으로 에이전트에게 거래 한도를 열어 주고, CUSUM 관리도로 성적을 감시하다가 한계를 넘으면 에이전트를 정지시킨다. 에이전트 키로는 출금할 수 없다.

서버는 viem으로 체인 ID와 금고의 풀·라우터·토큰을 확인하고, 금고 상태와 권한을 한 블록에서 읽어 해시를 재확인한다. `get_agent_vault_status`와 `get_agent_vault_rounds`는 이 데이터를 사용한다. `get_agent_decision`은 같은 금고와 체인에 연결된 에이전트가 원자적으로 저장한 판단 파일에서 공개 필드만 읽는다. 시장 시각, 판단 시각, 제출 상태를 구분한다. 금고 주소는 `QC_VAULT_ADDRESS`, RPC는 `QC_VAULT_RPC_URL`로 지정한다.

`analyze_trade_intent`에서 일회성 요청은 풀의 실제 가격 충격·규모를 검토한 뒤 지갑별 `prepare_trade`로 연결된다. 자율운용 요청은 운용 예산, 1회 한도와 원하는 전략을 검토하는 초안이다. 금고 자격 한도는 자율운용 경로에서만 사용한다. Python 에이전트는 자체 신호를 평가하고 `POST /api/agent/preflight`의 검사 결과를 받아 실제 Vault 호출 전에 시뮬레이션한다. 화면의 검사도 같은 읽기 전용 서비스를 쓴다.

| 구성 요소 | 위치 | 책임 |
|---|---|---|
| 금고 | `vault/src/QCVault.sol`, `vault/src/libraries/QCStats.sol` | 예측 기록, 채점, 자격 심사, 관리도, 거래 한도와 리스크 검사, HSKSwap SwapRouter02 호출 |
| 에이전트 | `vault/agent/run.py` | 만기 라운드 확정, 다음 예측 제출, 한도 안의 거래, 기록 파일 작성 |
| 배포 | `vault/script/Deploy.s.sol` | 메인넷 기본 정책으로 금고 배포 |
| 검증 자료 | `vault/research/`, `vault/data/` | 45일 풀 기록 수집, 백테스트, 심사 규칙 리플레이 |
