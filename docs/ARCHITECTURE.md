# 시스템 구조

브라우저는 현재 정적 시작 화면을 표시한다. 이후 Vault 상태와 Agent 의사결정 화면은 frontend/src에서 확장한다. Node HTTP 서버의 현재 API는 GET /health이다.

| 백엔드 모듈 | 현재 책임 |
|---|---|
| market-data | MarketDataProvider가 결정적인 Mock 관측값을 반환 |
| strategies | Proposal 타입 소유. 전략 규칙 확장 위치 |
| agents | TradingAgent가 관측값으로 hold 제안 생성. 추후 OpenAI 구현 교체 지점 |
| risk | RiskEngine이 제안을 독립 검토하고 hold만 승인 |
| execution | DexAdapter가 승인된 제안을 받아 모의 결과 반환 |
| blockchain | 네트워크별 공식 토큰 목록 및 viem 읽기 검사 |

모듈 연결 순서는 관측 → 제안 → 리스크 검토 → 승인 시 모의 실행이다. 백엔드 테스트가 이 경로와 거절 사례를 검증한다. 서버에는 거래 엔드포인트나 백그라운드 주문 작업이 없다.

contracts는 독립 workspace이며 로컬 Solidity 예제로 도구 체인만 검사한다. Vault 자산 보관 및 권한 모델 설계는 다음 단계다.
