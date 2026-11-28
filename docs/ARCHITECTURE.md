# 시스템 구조

브라우저는 Vite 프록시를 통해 Node HTTP 서버의 /api/liquidity/pool, /depth, /distribution을 조회해 메인넷 유동성을 표시한다. 세 경로는 /api/liquidity 아래에 있다. GET /health는 기존 Mock 환경의 상태를 반환한다.

| 백엔드 모듈 | 현재 책임 |
|---|---|
| market-data | Mock 관측값 공급 및 독립적인 메인넷 유동성 스냅샷 수집·계산 |
| strategies | Proposal 타입 소유. 전략 규칙 확장 위치 |
| agents | TradingAgent가 관측값으로 hold 제안 생성. 추후 OpenAI 구현 교체 지점 |
| risk | RiskEngine이 제안을 독립 검토하고 hold만 승인 |
| execution | DexAdapter가 승인된 제안을 받아 모의 결과 반환 |
| blockchain | 네트워크별 토큰, HSKSwap 배포·오라클·분석 설정, 읽기용 ABI |

모듈 연결 순서는 관측 → 제안 → 리스크 검토 → 승인 시 모의 실행이다. 백엔드 테스트가 이 경로와 거절 사례를 검증한다. 서버에는 거래 엔드포인트나 백그라운드 주문 작업이 없다.

contracts는 독립 workspace이며 로컬 Solidity 예제로 도구 체인만 검사한다. Vault 자산 보관 및 권한 모델 설계는 다음 단계다.
