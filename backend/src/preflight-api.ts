import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { failure } from './market-data/liquidity.js';
import { agentPreflight, type PreflightDeployment } from './risk/agent-preflight.js';

function respond(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
const reject = (code: string, reason: string) => ({ status: 'REJECTED', approved: false, code, reason, liveExecution: false });
let active = 0;
export async function handleAgentPreflight(req: IncomingMessage, res: ServerResponse,
  read?: Parameters<typeof agentPreflight>[1], deployment?: PreflightDeployment) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return respond(res, 405, reject('METHOD_NOT_ALLOWED', 'POST 요청을 사용하세요.'));
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return respond(res, 415, reject('CONTENT_TYPE', 'JSON 요청 본문이 필요합니다.'));
  if (active >= 8) {
    res.setHeader('Retry-After', '2');
    return respond(res, 429, reject('BUSY', '동시 견적 요청 한도에 도달했습니다.'));
  }
  active++;
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const data = Buffer.from(chunk);
      bytes += data.byteLength;
      if (bytes > 4096) {
        res.setHeader('Connection', 'close');
        return respond(res, 413, reject('REQUEST_TOO_LARGE', '견적 요청이 너무 큽니다.'));
      }
      chunks.push(data);
    }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return respond(res, 400, reject('INVALID_JSON', '유효한 JSON 본문이 필요합니다.')); }
    return respond(res, 200, await agentPreflight(body, read, deployment));
  } catch (error) {
    if (error instanceof z.ZodError) return respond(res, 400, reject('INVALID_INPUT', '체인·주소·수량·슬리피지·방향의 입력 형식을 확인하세요.'));
    const reason = failure(error);
    res.setHeader('Retry-After', '15');
    return respond(res, reason === 'RPC rate limit' ? 429 : 503, reject('MARKET_DATA_UNAVAILABLE', reason));
  } finally { active--; }
}
