import re,sys,glob,collections
D=sys.argv[1]; r=open(D+"/records.nm").read()
made=collections.defaultdict(set)
for f in re.finditer(r"^func (\w+)_get = \(int id, string key, out int\) \{\n(.*?)^\}",r,re.S|re.M):
    for c in re.finditer(r'\t\tcase "(\w+)" \{\n(.*?)\n\t\t\}\n(?=\t\t(?:case)|\t\}|$)',f[2]+"",re.S):
        for l in re.findall(r"(?:return|= )(.*)",c[2]):
            made[c[1]].add(l)
def split(s,i):
    d=0;j=i
    while j<len(s):
        c=s[j]
        if c=='"':
            j+=1
            while s[j]!='"' : j+= 2 if s[j]=="\\" else 1
        elif c in "([": d+=1
        elif c in ")]":
            d-=1
            if d==0: return j
        j+=1
bad=collections.Counter()
for p in glob.glob(D+"/*.nm"):
    if p.endswith("records.nm") or p.endswith("mixed.nm"): continue
    for n,l in enumerate(open(p),1):
        for m in re.finditer(r"mixed\.as_(array|object)\(object_get\(",l):
            e=split(l,m.end()-1)
            if e is None: continue
            name=re.search(r'"(\w+)"$',l[m.start():e])
            if not name: continue
            k=re.match(r", ([^)]*)\)",l[e+1:])
            if not k: continue
            got=" ".join(made.get(name[1],[])) 
            K=k[1]
            ok = re.search(re.escape(K)+r"\)",got) if m[1]=="array" else re.search(K+r"\b",got)
            if not ok: bad[(name[1],m[1],K,p.split("/")[-1],n)]+=1
for b in bad: print(*b, "| has", " ".join(sorted(set(re.findall(r"KIND_\w+(?: \+ REC_\w+)?|REC_\w+|mixed\.\w+"," ".join(made.get(b[0],[])))))))
