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

| 네트워크 | Factory | Quoter | SwapRouter02 |
|---|---|---|---|
| 177 | `0x972cA9D1662F5e029cD18327D29026532E84c742` | `0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD` | `0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3` |
| 133 | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0` | `0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC` | `0xa6914E66690c6794244B5f66a09eAEbf66254237` |

재확인할 때는 체인 ID를 검사하고 한 블록 번호를 고정한다. 세 주소에 eth_getCode를 호출한 뒤 Router·Quoter의 factory()를 대조한다. WHSK/USDT에는 getPool(tokenA, tokenB, fee)을 100, 500, 3000, 10000 순서로 조회했다. 0이 아닌 풀에서 liquidity()를 읽고 같은 fee로 quoteExactInputSingle((tokenIn,tokenOut,amountIn,fee,sqrtPriceLimitX96))을 호출한다. 이번 견적의 sqrtPriceLimitX96은 0이었다. 다른 페어와 거래 크기는 별도 검증 대상이다. [네트워크 기준](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/network-info) · [토큰 기준](https://docs.hskchain.net/docs/Build-on-HashKey-Chain/Token-Contracts)
