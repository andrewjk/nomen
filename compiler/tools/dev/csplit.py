# csplit.py <main.m> <parts>: split one generated C file into parts that compile on their own
import re,sys
src=sys.argv[1]; n=int(sys.argv[2]); out=src.rsplit("/",1)[0]
strip=re.compile(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|//.*')
items=[];cur=[];depth=0;comment=False
for line in open(src,encoding="utf-8",errors="surrogateescape"):
    cur.append(line)
    t=line
    if comment:
        if "*/" not in t: continue
        t=t.split("*/",1)[1]; comment=False
    if '"' in t or "'" in t or "//" in t: t=strip.sub("",t)
    while "/*" in t:
        a,b=t.split("/*",1)
        if "*/" in b: t=a+b.split("*/",1)[1]
        else: t=a; comment=True
    depth+=t.count("{")-t.count("}")
    if depth==0 and not comment and not line.endswith("\\\n"):
        s=t.rstrip()
        if s=="" and len(cur)==1: cur=[]; continue
        if s.endswith((";","}")) or cur[0].startswith("#") or s=="":
            items.append("".join(cur)); cur=[]
assert depth==0,(depth,); 
if cur: items.append("".join(cur))
head=re.compile(r'^(?!typedef|struct [A-Za-z0-9_]+ \{|union [A-Za-z0-9_]+ \{|enum|#|@)([^;={]*\))\s*(__attribute__\(\([^{]*\)\))?\s*\{')
funcs=[];others=[]
for i,x in enumerate(items):
    y=re.sub(r'^(\s*(//[^\n]*\n|/\*.*?\*/))*\s*','',x,flags=re.S)
    m=head.match(y)
    if m and not re.search(r'\bstatic\b',m.group(0)): funcs.append((i,x))
    else: others.append((i,x,y))
def body(x): return x[x.index("{"):] if "{" in x else ""
def shared(y):
    """What the parts after the first see of an item that isn't a function."""
    if y.startswith(("#","typedef","struct","union","enum","extern","__attribute__","__declspec","@")): return y
    line=y.split("\n")[0]
    if head.match(re.sub(r'^static ','',y)) : return y            # static function
    if "=" in line or not y.rstrip().endswith(")"+";"):
        d=re.sub(r'^static ','',y).split("=")[0].strip().rstrip(";")
        return "extern "+d+";\n"
    return y
declared=set(re.findall(r"\b([A-Za-z_0-9]+)\(",open(out+"/main.h",errors="surrogateescape").read()))
for i,x in funcs:
    y=re.sub(r'^(\s*(//[^\n]*\n|/\*.*?\*/))*\s*','',x,flags=re.S); m=head.match(y); name=re.search(r"([A-Za-z_0-9]+)\(",m.group(1))
    if name and name.group(1)!="main" and name.group(1) not in declared: p=m.group(1).strip()+";\n"; others.append((i,p,p))
others.sort()
first=[];rest=[]
for i,x,y in others:
    isfn=head.match(re.sub(r'^static ','',y))
    if y.startswith("static ") and not isfn and "(" not in y.split("=")[0]:
        first.append(re.sub(r'^static ','',y)); rest.append(shared(y))
    else: first.append(y if y else x); rest.append(shared(y) if y else x)
total=sum(len(x) for _,x in funcs); size=total/n; k=0; got=0; parts=[[] for _ in range(n)]
for _,x in funcs:
    parts[k].append(x); got+=len(x)
    if got>size*(k+1) and k<n-1: k+=1
# Small functions are copied to every part for inlining, as they would be in one file.
def small(x):
    b=re.sub(r"(?m)^#line.*\n|^\s*//.*\n","",x)
    return len(b)<900 and "static" not in b and " main(" not in b[:200] and "asm" not in b
inl=[]
for k,p in enumerate(parts):
    for x in p:
        if small(x):
            y=re.sub(r'^(\s*(//[^\n]*\n|/\*.*?\*/|#line[^\n]*\n))*\s*','',x,flags=re.S)
            inl.append((k,"extern inline __attribute__((gnu_inline)) "+re.sub(r"(?m)^#line.*\n","",y)))
print(len(inl),"small,",sum(len(x) for _,x in inl)//1000,"KB")
for k in range(n):
    with open(f"{out}/part{k}.m","w",encoding="utf-8",errors="surrogateescape") as f:
        f.write("\n".join(first if k==0 else rest)); f.write("\n"); f.write("\n".join(x for j,x in inl if j!=k)); f.write("\n"); f.write("\n".join(parts[k]))
print(len(funcs),"functions in",n,"parts")
