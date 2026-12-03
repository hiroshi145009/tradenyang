"""Walk-forward backtest of the gap model against the frequency baseline.

Needs numpy and the CSV files written by collect.py. Prints, per horizon and deadband, the
mean and spread of the per-round score difference and the sample size a one-sided 5% test
needs for 80% power. gate_simulation.py replays the qualification gate over the same data.
"""
import csv, math, bisect, random, sys
import numpy as np
import os
D=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','data','')
sw=[(int(r['ts']),int(r['tick']),int(r['amount1'])/1e6) for r in csv.DictReader(open(D+'swaps.csv'))]
ts=[s[0] for s in sw]; tk=[s[1] for s in sw]
# cumulative integral of tick step function from ts[0]
cum=[0.0]
for i in range(1,len(sw)): cum.append(cum[-1]+tk[i-1]*(ts[i]-ts[i-1]))
def integ(T):
    i=bisect.bisect_right(ts,T)-1
    if i<0: return None
    return cum[i]+tk[i]*(T-ts[i])
def twap(T,w=600):
    a=integ(T-w); b=integ(T)
    if a is None or b is None: return None
    return (b-a)/w
def spot(T):
    i=bisect.bisect_right(ts,T)-1
    return tk[i] if i>=0 else None
ku=[(int(r['ts']),float(r['close']),float(r['quoteVolume'])) for r in csv.DictReader(open(D+'cex_kucoin_5m.csv'))]
kts=[k[0] for k in ku]
LOG=math.log(1.0001)
def cex_tick(T):
    # last candle fully closed at or before T (candle ts = open time)
    i=bisect.bisect_right(kts,T-300)-1
    if i<0: return None
    return math.log(ku[i][1]*1e-12)/LOG
def flow(T,w=3600):
    i=bisect.bisect_right(ts,T-w); j=bisect.bisect_right(ts,T)
    return j-i, sum(s[2] for s in sw[i:j])
def rounds(H,dead,step=None):
    step=step or H
    T=(ts[0]//step+2)*step+3600; out=[]
    while T+H<=ts[-1]:
        s=twap(T); e=twap(T+H); c=cex_tick(T); c1=cex_tick(T-H)
        if s is not None and e is not None and c is not None and c1 is not None and twap(T-H) is not None:
            d=e-s; y=2 if d>dead else (0 if d<-dead else 1)
            n,net=flow(T,H)
            out.append(dict(T=T,y=y,d=d,gap=c-s,mom=s-twap(T-H),dev=spot(T)-s,n=n,net=net,cexr=c-c1))
        T+=step
    return out
def brier(p,y): return sum((p[k]-(1 if k==y else 0))**2 for k in range(3))
def softmax(z):
    z=z-z.max(axis=1,keepdims=True); e=np.exp(z); return e/e.sum(axis=1,keepdims=True)
def fit(X,y,l2=1.0,it=400,lr=0.5):
    n,d=X.shape; W=np.zeros((d,3)); Y=np.eye(3)[y]
    for _ in range(it):
        P=softmax(X@W); G=X.T@(P-Y)/n+l2*W/n; W-=lr*G
    return W
def feats(R,mu=None,sd=None):
    g=np.array([r['gap'] for r in R]); 
    F=np.column_stack([np.clip(g,-150,150)/30, np.clip(np.abs(g)-30,0,150)/30, np.clip(g-30,0,150)/30, np.clip(-g-30,0,150)/30,
        np.clip([r['mom'] for r in R],-100,100)/30, np.clip([r['dev'] for r in R],-50,50)/10, np.log1p([r['n'] for r in R]), np.clip([r['cexr'] for r in R],-150,150)/30])
    return np.column_stack([np.ones(len(R)),F])
def evaluate(H,dead,warm,verbose=True):
    R=rounds(H,dead); n=len(R); cut=int(n*0.6)
    tr,te=R[:cut],R[cut:]
    W=fit(feats(tr),np.array([r['y'] for r in tr]))
    P=softmax(feats(te)@W)
    P=np.clip(P,0.02,0.96); P=P/P.sum(axis=1,keepdims=True)
    freq=[sum(1 for r in tr if r['y']==k) for k in range(3)]
    counts=list(freq) if warm else [0,0,0]
    ds=[]; 
    for i,r in enumerate(te):
        tot=sum(counts); base=[(counts[k]+1)/(tot+3) for k in range(3)]
        ds.append(brier(base,r['y'])-brier(P[i],r['y']))
        counts[r['y']]+=1
    ds=np.array(ds); m=ds.mean(); s=ds.std(ddof=1); delta=m/s
    tefreq=[sum(1 for r in te if r['y']==k)/len(te) for k in range(3)]
    if verbose: print(f"H={H:5d} dead={dead:3d} warm={warm!s:5} rounds tr/te={len(tr)}/{len(te)} trainFreq={[round(f/len(tr),2) for f in freq]} testFreq={[round(f,2) for f in tefreq]} meanD={m:.4f} sdD={s:.4f} delta={delta:.3f} n80={((1.645+0.842)/delta)**2 if delta>0 else float('inf'):.0f}")
    return ds,delta,R
if __name__=='__main__':
    R=rounds(3600,10)
    g=np.array([r['gap'] for r in R]); print('gap(cex-pool) ticks: mean',g.mean().round(1),'sd',g.std().round(1),'pcts',np.percentile(g,[1,5,25,50,75,95,99]).round(0))
    d=np.array([r['d'] for r in R]); print('1h twap move: sd',d.std().round(1),'abs pcts',np.percentile(abs(d),[50,75,90,95,99]).round(1), 'corr(gap,move)',np.corrcoef(g,d)[0,1].round(3))
    for H in (1800,3600,7200,14400):
        for dead in (5,10,20):
            for warm in (False,True):
                evaluate(H,dead,warm)
