# AgentVault
HashKey Chain용 AI Vault Curator 개발 환경. 현재 API와 화면은 로컬에서 실행하며, DEX와 에이전트는 Mock이다.

## Windows에서 시작하기

Node.js 22.16.0, npm 10.9.2 기준. PowerShell에서 아래 명령을 실행한다.

```powershell
cd C:\dev\agentvault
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

## 검증

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run rpc:check
```

개별 실행은 `npm.cmd run build -w frontend`, `npm.cmd test -w backend`, `npm.cmd run build -w contracts`, `npm.cmd test -w contracts` 형식이다. Solidity 테스트는 로컬 시뮬레이터에서 실행한다. RPC 검사는 각 네트워크의 체인 ID와 최신 블록을 조회한다.

기본 설정은 키 없이 동작한다. 포트나 RPC를 변경하려면 루트에서 `Copy-Item .env.example .env`를 한 번 실행하고 값을 편집한다. OPENAI_API_KEY와 DEV_WALLET_ADDRESS는 향후 연동용 예약 항목이다. 프런트엔드에는 서버 환경 변수를 전달하지 않는다.

[시스템 구조](docs/ARCHITECTURE.md) · [DEX 검증 기록](docs/DEX_INTEGRATION.md) · [참가 조건](docs/HACKATHON_REQUIREMENTS.md)
