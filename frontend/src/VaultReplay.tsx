import { useState } from 'react';
import replay from '../../vault/docs/data/replay.json';
import { stageLabel } from './vault-format';

const series = [
  { name: '매매냥이', rounds: replay.agents.model.rounds, stroke: '#f0f0f2', dash: undefined },
  { name: '과거 빈도 예측', rounds: replay.agents.recitesFrequency.rounds, stroke: '#9db4c3', dash: '5 3' },
  { name: '항상 보합 예측', rounds: replay.agents.alwaysFlat.rounds, stroke: '#b99a82', dash: '2 3' }
];
const scores = series.flatMap(s => s.rounds.map(r => r.cum));
const low = Math.floor(Math.min(0, ...scores) / 5) * 5;
const high = Math.ceil(Math.max(0, ...scores) / 5) * 5;
const x = (round: number) => 34 + (round - 1) / (replay.testRounds - 1) * 448;
const y = (point: number) => 142 - (point - low) / (high - low) * 124;
const paths = series.map(s => s.rounds.map((r, i) => x(i + 1).toFixed(1) + ',' + y(r.cum).toFixed(1)).join(' '));
export default function VaultReplay() {
  const [round, setRound] = useState(replay.testRounds);
  const point = replay.agents.model.rounds[round - 1];
  return <div className="vault-replay">
    <h3>과거 시뮬레이션 · 누적 예측 점수 차이</h3>
    <p>기준선의 Brier 점수에서 각 모델의 점수를 뺀 누적값입니다. 0보다 높으면 해당 기간의 방향 예측에서 기준선을 앞선 것입니다.</p>
    <svg viewBox="0 0 500 165" role="img" aria-label="검증 라운드별 세 예측 모델의 누적 점수 차이">
      {[low, 0, high].map(tick => <g key={tick}><line x1="34" x2="482" y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? '#777' : '#38383c'} /><text x="28" y={y(tick) + 4} textAnchor="end">{tick}</text></g>)}
      {series.map((s, i) => <polyline key={s.name} points={paths[i]} fill="none" stroke={s.stroke} strokeWidth="2" strokeDasharray={s.dash} />)}
      {replay.agents.model.transitions.map(t => <circle key={t.round} cx={x(t.round)} cy={y(replay.agents.model.rounds[t.round - 1].cum)} r="3.5" fill="#f3c083"><title>{t.round + '회 · ' + stageLabel(t.to)}</title></circle>)}
      <line x1={x(round)} x2={x(round)} y1="14" y2="144" stroke="#aaa" strokeDasharray="2 3" />
      <text x="34" y="158">1회</text><text x="482" y="158" textAnchor="end">{replay.testRounds}회</text>
    </svg>
    <div className="replay-series">{series.map(s => <span key={s.name}><i style={{ borderColor: s.stroke, borderTopStyle: s.dash ? 'dashed' : 'solid' }} />{s.name} {s.rounds[round - 1].cum.toFixed(2)}</span>)}</div>
    <label className="vault-range">검증 라운드 <b>{round} / {replay.testRounds}</b>
      <input type="range" min={1} max={replay.testRounds} value={round} onChange={e => setRound(Number(e.target.value))} /></label>
    <p className="vault-detail">{new Date(point.t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · 실제 {['하락', '보합', '상승'][point.y]} · {stageLabel(point.stage)}</p>
    <div className="vault-actions">{replay.agents.model.transitions.map(t =>
      <button type="button" key={t.round} onClick={() => setRound(t.round)}>{t.round}회 · {stageLabel(t.to)}</button>)}</div>
  </div>;
}
