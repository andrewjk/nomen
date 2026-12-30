# cmpout.py <reference dir> <port dir>: a line for each file that differs (numbered temporaries count from the first use)
import os,sys,re
a,b=sys.argv[1:3]; same=0; near=0
def norm(t):
    seen={}
    def f(m):
        d=seen.setdefault(m[1],{}); return m[1]+"#"+str(d.setdefault(m[2],len(d)))
    return re.sub(r"((?:\b|_)[A-Za-z_][A-Za-z_.]*?_?)(\d+)(?![0-9])",f,t)
for f in sorted(os.listdir(b)):
    if f.endswith('.err'): continue
    x=open(f"{a}/{f}",errors="replace").read()
    y=open(f"{b}/{f}",errors="replace").read()
    if x==y: same+=1; continue
    if x.count("\n")==y.count("\n") and norm(x)==norm(y): near+=1; continue
    x=x.split("\n"); y=y.split("\n")
    d=[i for i,(p,q) in enumerate(zip(x,y)) if p!=q and norm(p)!=norm(q)]
    i=d[0] if d else min(len(x),len(y))
    err=""
    if os.path.exists(f"{b}/{f}.err"): err=open(f"{b}/{f}.err",errors="replace").read().strip().split("\n")[-1][:150]
    print(f"{f} {len(x)}/{len(y)} at {i+1} {err}\n   - {(x+[''])[min(i,len(x))][:170]}\n   + {(y+[''])[min(i,len(y))][:170]}")
print(len(os.listdir(b))//2,"files: same",same,"but for numbers",near)
