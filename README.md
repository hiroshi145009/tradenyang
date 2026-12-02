# TradeNyang (매매냥이)

*Your Purr-fect AI Trading Agent.*

An AI-powered onchain trading agent that discovers trading opportunities, analyzes liquidity and execution costs, and optimizes trades across DEXs.

현재 HSKSwap Liquidity Analyzer는 HashKey 메인넷의 WHSK/USDT 풀을 읽어 주문 규모별 견적, 수수료 효과와 가격 충격을 비교한다. 에이전트와 실행 어댑터는 Mock으로 동작한다. 여러 DEX의 견적 비교와 거래 최적화는 향후 개발 목표다.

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

별도 터미널에서 상태를 확인한다. 정상 응답은 status=ok, mode=mock이다.

```powershell
Invoke-RestMethod http://127.0.0.1:3001/health
```

## HSKSwap 유동성 분석

위의 두 개발 서버를 함께 실행하고 http://127.0.0.1:5173 에 접속한다. 처음 열 때 한 번 조회하며 Refresh로 최신 블록을 다시 읽는다. 세 API는 한 블록의 결과를 공유한다. 일반 요청의 캐시는 15초이며, 수동 갱신은 진행 중이거나 방금 완료된 조회(1초 이내)를 합친다. RPC 장애 시에는 15초 후 다시 시도한다.

| GET 경로 (기본 http://127.0.0.1:3001) | 결과 |
|---|---|
| `/api/liquidity/pool` | 가격, 토큰 주소·잔액, 활성 L, 수수료·틱, 오라클 상태와 TVL |
| `/api/liquidity/depth` | 양방향 9개 규모별 입력·출력, 평균가, 충격, 초기화 틱 통과 수와 최종 가격 |
| `/api/liquidity/distribution` | 현재 틱 주변의 구간별 가격과 활성 L |

RPC는 루트 환경 변수 `HASHKEY_MAINNET_RPC_URL`로 변경한다. 기본 페어·수수료·Factory·Quoter·주문 크기·분포 범위는 `backend/src/blockchain/hskSwap.ts`에 모았다. USD 피드가 유효기간을 넘기면 해당 평가를 생략한다. [실측 결과와 계산식](docs/LIQUIDITY_ANALYSIS.md)

## 빌드와 테스트

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run rpc:check
```

개별 실행은 `npm.cmd run build -w frontend`, `npm.cmd test -w backend`, `npm.cmd run build -w contracts`, `npm.cmd test -w contracts` 형식이다. Solidity 테스트는 로컬 시뮬레이터에서 실행한다. RPC 검사는 각 네트워크의 체인 ID와 최신 블록을 조회한다.

기본 설정은 키 없이 동작한다. 포트나 RPC를 변경하려면 루트에서 `Copy-Item .env.example .env`를 한 번 실행하고 값을 편집한다. OPENAI_API_KEY와 DEV_WALLET_ADDRESS는 향후 연동용 예약 항목이다. 프런트엔드에는 서버 환경 변수를 전달하지 않는다.

[시스템 구조](docs/ARCHITECTURE.md) · [DEX 검증 기록](docs/DEX_INTEGRATION.md) · [참가 조건](docs/HACKATHON_REQUIREMENTS.md)
