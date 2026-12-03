# Horizon Seoul · Track 1

등록과 프로젝트 제출은 **2026-12-03 13:00 KST**에 함께 마감된다. 개인·팀 모두 참가할 수 있으며 하나의 트랙을 선택한다. 해커톤 기간에 독창적인 프로젝트를 새로 개발하거나 재구축하고 HSK Chain을 기반으로 구현해야 한다. 공식 권장 도구 사용은 가점 요소다. [주최 측 공지](https://luma.com/mwn8lt3q)

Track 1은 시장과 온체인 관측에서 매매 신호를 도출해 DEX 거래로 연결하는 에이전트가 목표다. 아래 여섯 항목은 주최 측 개발 방향을 TradeNyang 작업으로 옮긴 것이다.

- [x] HashKey Mainnet의 HSKSwap WHSK/USDT 풀과 Quoter를 요청 시 블록 단위로 조회. [검증 범위](DEX_INTEGRATION.md)
- [ ] AI 전략과 신호 근거 기록
- [ ] 페어별 스프레드·차익 기회 탐색
- [ ] 주문 실행 및 포지션 추적
- [ ] 손절 및 주문 전 리스크 검증
- [ ] 거래 내역·손익에 대한 대화형 조회

## 제출 준비

- [ ] DoraHacks에서 참가 등록 및 기한 내 제출. 데모 영상과 Git 링크 준비. [신청 페이지](https://dorahacks.io/hackathon/hskchainseoul/detail)
- [ ] 12월 4일 데모팀 안내 확인. 서울 현장 발표 가능 팀은 선정 시 우선 고려되며 데모데이는 12월 5일이다.
- [ ] 데모팀 선정 시 메인넷 스마트 컨트랙트 배포 조건 검토. 상금 수령에도 메인넷 배포가 필요하다. 실행 전 사용자 명시적 승인을 받는다. [공식 규칙](https://luma.com/mwn8lt3q)

2026-12-03 재확인한 공지는 참가 등록·프로젝트 제출 마감과 데모 발표팀의 스마트 컨트랙트 배포 요건을 구분한다. 현재 `contracts`에는 로컬 환경 확인용 Solidity 라이브러리와 테스트만 있다. TradeNyang 자체 메인넷 배포 주소·영수증과 제출 완료 증빙은 없다. 기존 HSKSwap 주소는 외부 DEX의 배포 기록이다. [주최 측 참가 및 제출 규칙](https://luma.com/mwn8lt3q)

[개발자 포털](https://hashfans.io/) · [QuickStart](https://docs.hskchain.net/docs/Developer-QuickStart) · [네트워크](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/network-info) · [토큰](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Token-Contracts) · [테스트 HSK Faucet](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Tools/Faucet)
