# Horizon Seoul · Track 1

등록과 프로젝트 제출은 **2026-12-03 13:00 KST**에 함께 마감된다. 개인·팀 모두 참가할 수 있으며 하나의 트랙을 선택한다. 해커톤 기간에 독창적인 프로젝트를 새로 개발하거나 재구축하고 HSK Chain을 기반으로 구현해야 한다. 공식 권장 도구 사용은 가점 요소다. [주최 측 공지](https://luma.com/mwn8lt3q)

Track 1은 시장과 온체인 관측에서 매매 신호를 도출해 DEX 거래로 연결하는 에이전트가 목표다. 아래 여섯 항목은 주최 측 개발 방향을 TradeNyang 작업으로 옮긴 것이다.

- [x] HashKey Mainnet의 HSKSwap 풀과 Quoter를 요청 시 블록 단위로 조회한다. [검증 범위](DEX_INTEGRATION.md)
- [x] AI 전략과 신호 근거를 기록한다. `vault/agent/`의 예측기가 2시간마다 확률 예측을 내고, 입력값을 `data/rationales/`에 저장한 뒤 그 해시를 예측과 함께 금고 컨트랙트에 기록한다.
- [x] 스프레드 기회를 탐색한다. `compare_swap_quotes`가 수수료 티어별 견적을 비교하고, 예측기는 풀 가격과 참조 거래소 가격의 차이를 주요 입력으로 쓴다.
- [x] 주문을 실행하고 포지션을 추적한다. 에이전트가 금고를 통해 HSKSwap SwapRouter02로 거래하고, 금고가 가치와 한도를 기록한다. 메인넷 포크에서 실제 풀을 대상으로 매수, 예측, 확정, 매도, 출금을 확인했다.
- [x] 손절과 주문 전 리스크를 검증한다. 금고가 자격 단계별 한도, 고정 상한, 재거래 간격, 현물가와 TWAP의 괴리 검사, 슬리피지 하한, 하루 손실 한도, 누구나 실행할 수 있는 손절 가격을 강제한다.
- [x] 성적과 한도를 대화로 조회한다. MCP 도구 `get_agent_vault_status`와 `get_agent_vault_rounds`가 금고를 읽는다. 대화로 거래를 실행하는 기능은 없다.

## 제출 준비

- [ ] DoraHacks에서 참가 등록 및 기한 내 제출. 데모 영상과 Git 링크 준비. [신청 페이지](https://dorahacks.io/hackathon/hskchainseoul/detail)
- [ ] 12월 4일 데모팀 안내 확인. 서울 현장 발표 가능 팀은 선정 시 우선 고려되며 데모데이는 12월 5일이다.
- [ ] 데모팀으로 선정되면 금고를 HSK Chain 메인넷에 배포한다. 배포 스크립트는 `vault/script/Deploy.s.sol`이고 메인넷 포크에서 실행을 확인했다. 실행 전 사용자 명시적 승인을 받는다.

주최 측 공지는 데모팀 선정 팀과 수상 팀에 HSK Chain 메인넷 배포를 요구한다. 제출 시점의 배포는 요구하지 않는다. 금고 컨트랙트는 `vault/src/QCVault.sol`에 있고, 제출 시점에는 메인넷에 배포하지 않았다. 기존 HSKSwap 주소는 외부 DEX의 배포 기록이다.

[개발자 포털](https://hashfans.io/) · [QuickStart](https://docs.hskchain.net/docs/Developer-QuickStart) · [네트워크](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/network-info) · [토큰](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Token-Contracts) · [테스트 HSK Faucet](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Tools/Faucet)
