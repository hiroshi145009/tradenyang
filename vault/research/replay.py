"""Replay the vault's rules over real pool history.

The forecaster is fitted on the first 60% of the two-hour rounds and replayed on the rest, with the
same arithmetic the contract uses: forecasts in basis points, Brier scores scaled by 1e8, an add-one
baseline that starts from a prior, two looks that wait for enough non-flat rounds, and a CUSUM chart
calibrated when a tier is granted. Two forecasters with no skill run alongside for comparison.

Writes docs/data/replay.json for the dashboard. Needs numpy and the files written by collect.py.
"""
import json
import math
import os

import numpy as np

from backtest import feats, fit, rounds, softmax

H, DEAD = 7200, 5
POLICY = dict(tier1Rounds=30, tier1MinEvents=8, z1=1.645, tier2Rounds=60, tier2MinEvents=16, z2=2.326, k=0.5, h=4.0)
ONE = 10_000


def to_bp(p):
    bp = [int(v * ONE) for v in p]
    bp[bp.index(max(bp))] += ONE - sum(bp)
    return bp


def brier(bp, y):
    return sum((bp[k] - (ONE if k == y else 0)) ** 2 for k in range(3))  # scaled 1e8


def baseline(counts):
    total = sum(counts) + 3
    q0, q2 = (counts[0] + 1) * ONE // total, (counts[2] + 1) * ONE // total
    return [q0, ONE - q0 - q2, q2]


def passes(n, s, q, z):
    if n < 2 or s <= 0:
        return False
    s2, nq = s * s, n * q
    return nq <= s2 or s2 * (n - 1) >= z * z * (nq - s2)


def replay(test, forecasts, prior):
    counts, n, s, q, events, looks = list(prior), 0, 0, 0, 0, 0
    stage, cusum, ref, limit, out, marks = "Unqualified", 0.0, 0.0, 0.0, [], []

    def grant(to):
        nonlocal stage, cusum, ref, limit
        mean = s / n
        sd = math.sqrt(max(n * q - s * s, 0) / (n * (n - 1)))
        sd = max(sd, abs(mean))
        ref, limit, cusum, stage = mean - POLICY["k"] * sd, max(POLICY["h"] * sd, 1), 0.0, to

    for i, r in enumerate(test):
        f = forecasts(i, counts)
        b = baseline(counts)
        y = r["y"]
        d = brier(b, y) - brier(f, y)
        counts[y] += 1
        events += y != 1
        n, s, q = n + 1, s + d, q + d * d
        before = stage
        if stage in ("Tier1", "Tier2"):
            cusum = max(0.0, cusum + ref - d)
            if cusum > limit:
                stage = "Halted"
        if stage != "Halted":
            if looks == 0 and n >= POLICY["tier1Rounds"] and events >= POLICY["tier1MinEvents"]:
                looks = 1
                if passes(n, s, q, POLICY["z1"]):
                    grant("Tier1")
            elif looks == 1 and n >= POLICY["tier2Rounds"] and events >= POLICY["tier2MinEvents"]:
                looks = 2
                if passes(n, s, q, POLICY["z2"]):
                    grant("Tier2")
                elif passes(n, s, q, POLICY["z1"]):
                    if stage != "Tier1":
                        grant("Tier1")
                elif stage != "Unqualified":
                    stage, cusum = "Unqualified", 0.0
        var = (q - s * s / n) / (n - 1) if n > 1 else 0
        t = (s / n) / math.sqrt(var / n) if var > 0 else None
        if stage != before:
            marks.append(dict(round=n, to=stage))
        out.append(dict(t=r["T"], y=y, f=f, b=b, d=round(d / 1e8, 4), cum=round(s / 1e8, 4), tstat=None if t is None else round(t, 3), stage=stage))
    return dict(rounds=out, transitions=marks, finalStage=stage, n=n, events=events, meanDiff=round(s / n / 1e8, 5),
                tStatistic=out[-1]["tstat"])


def main():
    R = rounds(H, DEAD)
    cut = int(len(R) * 0.6)
    train, test = R[:cut], R[cut:]
    W = fit(feats(train), np.array([r["y"] for r in train]))
    P = np.clip(softmax(feats(test) @ W), 0.02, 0.96)
    P /= P.sum(axis=1, keepdims=True)
    freq = [sum(1 for r in train if r["y"] == k) for k in range(3)]
    prior = [round(100 * f / len(train)) for f in freq]
    prior[1] += 100 - sum(prior)
    fixed = to_bp([f / len(train) for f in freq])
    agents = {
        "model": lambda i, counts: to_bp(P[i]),
        "recitesFrequency": lambda i, counts: fixed,
        "alwaysFlat": lambda i, counts: [100, 9800, 100],
    }
    result = dict(horizonSeconds=H, deadbandTicks=DEAD, policy=POLICY, prior=prior, trainRounds=len(train), testRounds=len(test),
                  testFrom=test[0]["T"], testTo=test[-1]["T"], agents={k: replay(test, v, prior) for k, v in agents.items()})
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "data", "replay.json")
    json.dump(result, open(out, "w"), separators=(",", ":"))
    for k, v in result["agents"].items():
        print(k, "final", v["finalStage"], "n", v["n"], "events", v["events"], "meanDiff", v["meanDiff"], "t", v["tStatistic"], "transitions", v["transitions"])


if __name__ == "__main__":
    main()
