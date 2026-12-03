import numpy as np, math
from backtest import *
def feats2(R):
    g=np.array([r['gap'] for r in R]); net=np.array([r['net'] for r in R])
    F=np.column_stack([np.clip(g,-200,200)/50, np.clip(g-50,0,200)/50, np.clip(-g-50,0,200)/50, np.clip(g-90,0,200)/50, np.clip(-g-90,0,200)/50,
        np.clip([r['mom'] for r in R],-100,100)/30, np.clip([r['dev'] for r in R],-50,50)/10, np.log1p([r['n'] for r in R]), np.sign(net)*np.log1p(np.abs(net))/5, np.clip([r['cexr'] for r in R],-150,150)/30])
    return np.column_stack([np.ones(len(R)),F])
def passes(ds,z):
    n=len(ds); S=ds.sum()
    if S<=0: return False
    sd=ds.std(ddof=1)
    return sd==0 or S/n/(sd/math.sqrt(n))>=z
def run(H,dead,N,M,prior,F=feats2,z=1.645):
    R=rounds(H,dead); cut=int(len(R)*0.6); tr,te=R[:cut],R[cut:]
    W=fit(F(tr),np.array([r['y'] for r in tr]))
    P=np.clip(softmax(F(te)@W),0.02,0.96); P/=P.sum(axis=1,keepdims=True)
    fr=np.array([sum(1 for r in tr if r['y']==k) for k in range(3)])/len(tr)
    agents={'model':None,'freq':fr/fr.sum(),'overconf':np.array([0.01,0.98,0.01])}
    out={}
    for name,pv in agents.items():
        ok=tot=0; lens=[]
        for s in range(0,len(te)-N,3):
            counts=list(np.round(fr*prior)); ds=[]; ev=0; i=s
            while i<len(te):
                y=te[i]['y']; t=sum(counts); base=[(counts[k]+1)/(t+3) for k in range(3)]
                p=P[i] if pv is None else pv
                ds.append(brier(base,y)-brier(p,y)); counts[y]+=1; ev+= y!=1; i+=1
                if len(ds)>=N and ev>=M: break
            else: continue
            ok+=passes(np.array(ds),z); tot+=1; lens.append(len(ds))
        out[name]=(round(ok/max(tot,1),2), int(np.median(lens)) if lens else None, tot)
    return out
for F,nm in ((feats,'feats1'),(feats2,'feats2')):
    for H,dead in ((3600,5),(7200,5),(7200,10),(10800,5)):
        for N,M in ((30,0),(30,5),(30,8),(40,8)):
            print(nm,f"H={H} dead={dead} N={N} M={M} prior100:",run(H,dead,N,M,100,F))
