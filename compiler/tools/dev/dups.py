import re,glob,sys
d=sys.argv[1]
names={}
for f in sorted(glob.glob(d+'/*.nm')):
    for n,l in enumerate(open(f),1):
        m=re.match(r'(?:pub )?func (\w+) = \((.*)\)',l)
        if m:
            names.setdefault(m[1],[]).append(f'{f.split("/")[-1]}:{n}')
            ps=[re.sub(r' = .*','',p).split()[-1] for p in re.split(r', (?![^()]*\))',m[2]) if p.strip() and ' out ' not in ' '+p]
            for p in set(ps):
                if ps.count(p)>1: print('dup param',p,f.split('/')[-1],n,l[:260].strip())
        m=re.match(r'(?:pub )?(?:const|var)(?: \S+)? (\w+) =',l)
        if m: names.setdefault(m[1],[]).append(f'{f.split("/")[-1]}:{n}')
for k,v in names.items():
    if len(v)>1 and k!='main': print('dup name',k,v)
