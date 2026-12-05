# HSKSwap 연동 사전 검증

2026-11-27 KST에 공개 SDK 상수와 공식 RPC의 고정 블록 상태를 비교했다. 아래 Verified는 각 행에 적은 범위의 실측을 뜻한다.

| 항목 | 상태 | 근거와 범위 |
|---|---|---|
| SDK 배포 소스 | Verified | @hskswap/sdk-core 1.0.3의 HASHKEY_MAINNET_ADDRESSES와 HASHKEY_TESTNET_ADDRESSES에 V3 Factory, Quoter, SwapRouter02 상수가 있다. [배포 JS](https://unpkg.com/@hskswap/sdk-core@1.0.3/dist/sdk-core.cjs.development.js) |
| 공식 SDK 지정 | Unverified | 확인한 주최 측 공지와 체인 문서에서 해당 npm 게시자를 운영 주체로 인증하는 링크는 확인하지 못했다. 초기 구현은 viem으로 직접 읽는다. [주최 측](https://luma.com/mwn8lt3q) · [체인 문서](https://docs.hskchain.net/) |
| 메인넷 배포 | Verified | 체인 177, 블록 30708099. Factory, Quoter, Router 바이트코드는 각각 24535, 8273, 24497바이트였다. Router와 Quoter의 factory()가 같은 SDK Factory를 반환했다. [RPC](https://mainnet.hsk.xyz) |
| 테스트넷 배포 | Verified | 체인 133, 블록 36288339. 세 컨트랙트의 코드 길이가 각각 24535, 8273, 24497바이트이고 양쪽 factory()가 테스트넷 Factory를 반환했다. [RPC](https://testnet.hsk.xyz) |
| 테스트넷 거래 페어·견적 | Unverified | 테스트넷 공식 토큰 목록과 유동성이 있는 풀의 견적을 검증하지 못했다. 테스트 HSK 획득과 ERC-20 페어 구성은 별개다. [토큰 문서](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Token-Contracts) · [Faucet](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Tools/Faucet) |
| 메인넷 WHSK/USDT | Verified | 공식 토큰 주소로 Factory.getPool을 호출했다. 수수료 3000(0.30%)에서 풀 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC를 확인했다. [풀](https://hsk.blockscout.com/address/0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC) |
| 유동성 및 가격 조회 | Verified | 같은 메인넷 블록에서 pool.liquidity() = 1475813786831558685. 이는 현재 가격 구간의 V3 유동성 단위다. Quoter.quoteExactInputSingle을 eth_call로 실행해 WHSK 최소 단위 10^18 입력에 USDT 최소 단위 79099 출력을 얻었다. 이 수치는 해당 블록·거래 크기의 견적이다. [RPC](https://mainnet.hsk.xyz) |
| 자동 Swap 실행 | Blocked | Router를 통한 구현 후보를 확인했다. 지갑 권한, allowance, 슬리피지 한도, 실제 체결은 미검증이다. 이번 단계는 읽기 전용이며 실행 검증에는 별도 승인이 필요하다. [Router](https://hsk.blockscout.com/address/0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3) |

## 검증한 주소

### 메인넷 전체 풀 탐색 및 범용 견적

2026-12-03 KST, 체인 177에서 Subgraph의 실제 스키마와 데이터를 조회했다. `_meta`의 배포·블록 해시·인덱싱 오류 여부를 확인하고 블록 해시를 고정한 `pools` 페이지에서 주소·티어·생성 블록·누적 토큰 거래량을 읽었다. Subgraph의 `factories` 식별자는 SDK 배포 주소와 달랐다. Factory 주소는 기존 검증값을 사용하고, Blockscout의 Factory 이벤트 이력과 공식 RPC의 최근 이벤트를 이어서 실제 등록 풀을 대조했다. [HSKSwap Subgraph](https://graphnode.hashkeychain.net/subgraphs/name/hskswap) · [Factory 이벤트](https://hsk.blockscout.com/address/0x972cA9D1662F5e029cD18327D29026532E84c742?tab=logs)

| 검증 | 실제 결과 |
|---|---|
| 풀 수와 활동 | 블록 `30955133`에서 Subgraph 18개, Factory 이벤트 18개, Factory 등록 확인 18개. 현재 틱의 활성 유동성은 12개 풀에서 양수, 6개에서 0. 별도 스냅샷으로 18개 모두 토큰 메타데이터·잔액·초기화된 가격 확인. [블록](https://hsk.blockscout.com/block/30955133) |
| 24시간 거래량 | 블록 `30911777` 초과부터 `30954977`까지 양쪽 누적 토큰 거래량을 비교해 18개 풀의 변화를 확인했다. 15개는 변화가 0이었고 3개는 거래가 있었다. 거래 당시의 USD 가격 이력이 없어 이 3개의 USD 거래량은 미산출이다. [시작 블록](https://hsk.blockscout.com/block/30911777) · [끝 블록](https://hsk.blockscout.com/block/30954977) |
| 유동성 정렬 | 블록 `30955206`에서 USD 가격을 확인한 자산의 준비금은 11개 풀에서 계산 가능했다. 두 쪽 모두 평가 가능한 풀은 0개였다. MCP가 반환한 첫 페이지의 10개 풀은 아래와 같다. [블록](https://hsk.blockscout.com/block/30955206) |
| WHSK가 없는 풀 | 실제 Codex CLI가 한국어 요청으로 `discover_pools`와 `analyze_pool`을 호출했다. 블록 `30955060`의 WETH/USDT 0.30% 풀에서 0.01 WETH 입력에 16.640822 USDT, 25개 틱 구간을 반환했다. [풀](https://hsk.blockscout.com/address/0xb92b79ed6b370D5cFee2E14B1D0983C258304C16) · [블록](https://hsk.blockscout.com/block/30955060) |
| 같은 페어의 두 수수료 티어 | 블록 `30955208`에서 1 USDC.e → WHSK를 비교했다. 0.30% 풀은 0.755723850931880148 WHSK를 반환했다. 1% 풀은 Quoter가 revert해 제외됐다. 같은 카탈로그에서 USDC.e/USDT 직접 풀은 0개였다. [0.30% 풀](https://hsk.blockscout.com/address/0xB580D654cE892181937Aac80EA165950CB7D0E02) · [1% 풀](https://hsk.blockscout.com/address/0x9861246B8BdF619Cc0e8C0422E0a662b51A2c3F4) · [블록](https://hsk.blockscout.com/block/30955208) |

기본 유동성 정렬의 첫 10개는 WHSK/USDT, WBTC/USDT, WETH/USDT, B/USDT, KUBIM/USDT, NVDAs/USDT, TSLAs/USDT, CRCLs/USDT, QQQs/USDT, AAPLs/USDT였다. 앞의 세 풀에서 USD 가격을 확인한 준비금은 각각 약 418,263.88달러, 44,931.36달러, 41,371.02달러였다. 이 순서는 각 풀의 USDT 쪽만 평가한 하한 기준이며, 전체 TVL 순위는 확인할 수 없었다. Subgraph의 일괄 USD 값은 사용하지 않는다.

### 기본 풀과 배포 주소의 이전 검증

2026-12-05 KST, Codex CLI에서 `analyze_trade_intent`를 호출해 HashKey 메인넷(177) 블록 `31054429`의 HSKSwap WHSK/USDT 0.30% 직접 풀을 확인했다. 100 USDT를 입력했을 때 예상 수령량은 약 1,407.692 WHSK였고, 허용 슬리피지 50 bps에서 최소 수령량은 약 1,400.654 WHSK였다. 이 실측은 읽기 전용 Quoter 시뮬레이션이다. 같은 세션에서 `get_agent_decision`은 설정된 메인넷 금고가 없어 실제 운용 기록을 제시할 수 없다고 응답했다. [해당 블록](https://hsk.blockscout.com/block/31054429)

2026-12-03 02:38:23 KST, 메인넷 블록 `30942984`에서 기존 수집기로 다시 확인했다. 공식 RPC에서 체인 ID 177을 읽고, Factory의 `getPool(WHSK, USDT, 3000)` 결과와 등록 풀을 대조했다. 풀·Router·Quoter의 `factory()`, 풀의 토큰 순서·수수료, 토큰별 decimals(18, 6), 잔액과 현재 가격 구간을 같은 블록에서 읽었다. QuoterV2의 1,000 USDT 입력 견적은 12,372.002533180609894386 WHSK였고 수수료 포함 가격 충격은 0.536981%였다. HSK/USD 피드는 유효 시간을 초과하여 USD TVL은 계산할 수 없었다. 조회 종료 시 블록 해시를 재확인했다. 검증 범위는 단일 풀의 읽기와 교환 시뮬레이션까지다. [메인넷 블록](https://hsk.blockscout.com/block/30942984) · [공개 RPC](https://mainnet.hsk.xyz)

같은 날 블록 `30943505`에서 인증된 MCP의 주소 분석을 공개 WHSK/USDT 풀 주소로 검증했다. WHSK와 USDT 각각의 `balanceOf(pool)`가 대시보드 수집기의 동일 블록 잔액과 일치했고, USDT의 `allowance(pool, Router)` 읽기에 성공했다. 단일 피드 만료로 지원 자산의 USD 합계는 비어 있었다. 개인 지갑·소유권·토큰 승인은 이 검증의 범위 밖이다. [메인넷 블록](https://hsk.blockscout.com/block/30943505)

| 네트워크 | Factory | Quoter | SwapRouter02 |
|---|---|---|---|
| 177 | `0x972cA9D1662F5e029cD18327D29026532E84c742` | `0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD` | `0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3` |
| 133 | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0` | `0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC` | `0xa6914E66690c6794244B5f66a09eAEbf66254237` |

재확인할 때는 체인 ID를 검사하고 한 블록 번호를 고정한다. 세 주소에 eth_getCode를 호출한 뒤 Router·Quoter의 factory()를 대조한다. WHSK/USDT에는 getPool(tokenA, tokenB, fee)을 100, 500, 3000, 10000 순서로 조회했다. 0이 아닌 풀에서 liquidity()를 읽고 같은 fee로 quoteExactInputSingle((tokenIn,tokenOut,amountIn,fee,sqrtPriceLimitX96))을 호출한다. 이번 견적의 sqrtPriceLimitX96은 0이었다. 다른 페어와 거래 크기는 별도 검증 대상이다. [네트워크 기준](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/network-info) · [토큰 기준](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Token-Contracts)
