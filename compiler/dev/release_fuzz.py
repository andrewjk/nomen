#!/usr/bin/env python3
"""Random programs, built plainly and with --release, have to print the same.

	python3 compiler/dev/release_fuzz.py [--seconds 40] [--seed 1] [--kind KIND] [--arch c]

Each kind is for some of what makes --release faster:
	loop   loops over lists, with ifs, and items of the turns before and after
	nest   a loop in a loop that keeps the best so far
	pairs  lists of floats, worked on two at a time
	twos   fields of points next to each other, in arrays and lists that may be the same
	rec    functions that call themselves
	made   structs that are made, given away, returned and freed

What prints something else is shown, and its program is kept: the last line says where.
"""
import argparse
import os
import random
import re
import subprocess
import sys
import tempfile
import time

options = argparse.ArgumentParser()
options.add_argument("--seconds", type=float, default=40)
options.add_argument("--seed", type=int, default=1)
options.add_argument("--kind", default="twos", choices=["loop", "nest", "pairs", "twos", "rec", "made"])
options.add_argument("--arch", default="", choices=["", "c"])
options = options.parse_args()

NOMEN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../build/nomen")
D = tempfile.mkdtemp(prefix="nomen-fuzz-") + "/"
R = random.Random(options.seed)
end = time.time() + options.seconds


def pairs(k):
    names='abc'[:R.randint(1,3)]; num=lambda: str(R.choice([0.0,1.0,2.0,3.0,-1.0,.5,1.5]))
    at=lambda: f'{R.choice(names)}.at(i)'
    atom=lambda: R.choice([at,at,at,num])()
    ex=lambda d=1: atom() if d==0 or R.random()<.3 else f'({ex(d-1)} {R.choice("+-*")} {ex(d-1)})'
    c=lambda: f'{ex(R.randint(0,1))} {R.choice(["<","<=",">",">=","==","!="])} {atom()}'
    t='\t\t'; body=''; has=[]
    for n in names:
        if R.random()<.85 or not has: body+=f'{t}{n}.set(i, {ex(2)})\n'; has.append(n)
    for _ in range(R.randint(1,3)):
        r=R.random(); q=c() if r<.6 else f'{c()} || {c()}'; q=q if R.random()<.8 or '||' in q else f'!({q})'
        arm=''.join(f'{t}\t{n}.set(i, {ex()})\n' for n in R.sample(has,R.randint(1,min(2,len(has)))))
        body+=f'{t}if {q} {{\n{arm}{t}}}\n'
    s=f'func f{k} = ({", ".join(f"ref List<float> {n}" for n in names)}, out float) {{\n\tvar i = 0\n\twhile {" && ".join(f"i < {n}.length" for n in names)}; i += 1 {{\n{body}\t}}\n\treturn 1.0\n}}\n'
    m=f'\tConsole.write_line("f{k}")\n\tfor n of 0..6 {{\n'
    for n in names: m+=f'\t\tvar {n} = floats(n * 3 + {R.randint(0,2)}, {R.randint(1,99)})\n'
    m+=f'\t\tconst r = f{k}({", ".join("ref "+n for n in names)})\n\t\tConsole.write_line("\\{{r}}")\n'+''.join(f'\t\tshow_f({n})\n' for n in names)
    return s,m+'\t}\n'
def rec(k):
    n=R.randint(1,3); ps='nab'[:n]; T=R.choice(['int']*5+['uint','int32'])
    if T!='int': n=1; ps='n'
    lit=lambda: str(R.randint(0,5))
    atom=lambda: R.choice([lambda:R.choice(ps),lambda:R.choice(ps),lit])()
    ex=lambda d=1: atom() if d==0 or R.random()<.4 else f'({ex(d-1)} {R.choice("+*^&|" if T=="uint" else "+-*^&|")} {ex(d-1)})'
    step=lambda: R.choice(['n - 1','n - 1','n - 2','n - 3'] if T!='uint' else ['n - 1'])
    call=lambda: f'f{k}({", ".join([step()]+[ex() for _ in ps[1:]])})'
    b=''; kind=R.random(); ncalls=0
    if T=='uint': base=f'\tif n == 0 {{\n\t\treturn {lit()}\n\t}}\n'
    elif kind<.35: base=f'\tif n < 0 {{\n\t\treturn {ex()}\n\t}}\n'+''.join(f'\tif n == {j} {{\n\t\treturn {j if R.random()<.8 else 7}\n\t}}\n' for j in range(R.randint(1,4)))
    else: base=f'\tif n <= {lit()} {{\n\t\treturn {ex()}\n\t}}\n'
    b+=base
    if R.random()<.3: b+=f'\tcount += {lit()}\n'
    if R.random()<.3: b+=f'\tif {ex()} {R.choice(["<","==",">"])} {ex()} {{\n\t\treturn {R.choice([call()+" + "+ex(),ex()+" + "+call(),call()])}\n\t}}\n'
    if R.random()<.25: b+=f'\tconst x = {call()}\n'; ps+='x'
    r=R.random()
    last=(call()+' + '+call() if r<.3 else ex()+' + '+call() if r<.5 else call()+' + '+ex() if r<.65 else call()+' - '+call() if r<.72 else call() if r<.8 else f'{ex()} + {call()} + {call()}' if r<.9 else f'{call()} * 3 + {call()}')
    b+=f'\treturn {last}\n'
    s=f'func f{k} = ({", ".join(T+" "+p for p in "nab"[:n])}, out {T}) {{\n{b}}}\n'
    m=f'\tConsole.write_line("f{k}")\n'+''.join(f'\tConsole.write_line("\\{{f{k}({", ".join([str(q)]+[lit() for _ in range(n-1)])})}} \\{{count}}")\n' for q in (0,1,2,3,5,9))
    return s,m
def made(k):
    plain=R.random()<.3; T='S' if plain else 'N'; names=[]; fresh=[0]; lit=lambda: str(R.randint(0,9))
    num=lambda own=(): R.choice([lit,lit,lambda:'n',lambda:'from.id']+([lambda:f'{R.choice(names)}.id'] if names else []))()
    cond=lambda: f'{num()} {R.choice(["<",">","=="])} {num()}'
    def new():
        r=R.random()
        if r<.3: return f'{T}()'
        if r<.45 and k: return f'f{R.randrange(k)}_{T}({num()}, from)'
        return f'{T}(id = {num()}, a = {num()})' if plain or R.random()<.5 else f'{T}(id = {num()}, name = "m\\{{{num()}}}")'
    def change(v):
        r=R.random()
        if plain or r<.25: return f'{v}.{R.choice(["id","a","b"])} {R.choice(["=","=","+="])} {num()}'
        if r<.4: return f'{v}.name = {R.choice([chr(34)+"s"+chr(92)+"{"+num()+"}"+chr(34),"from.name.copy()",chr(34)*2])}'
        if r<.6: return f'{v}.items.push({num()})'
        if r<.8: return f'{v}.next = Box<N>({new() if len(names)<2 or R.random()<.6 else "mv "+R.choice(names)})'
        if r<.87: return f'{v}.next = null'
        return f'{v} = {new() if len(names)<2 or R.random()<.6 else "mv "+R.choice(names)}'
    def block(d,ind,loop):
        t='\t'*ind; b=''; had=len(names)
        for _ in range(R.randint(1,5)):
            r=R.random()
            if r<.3 or not names: v=f'v{fresh[0]}'; fresh[0]+=1; b+=f'{t}var {v} = {new()}\n'; names.append(v)
            elif r<.7: b+=f'{t}{change(R.choice(names))}\n'
            elif r<.85 and d<2: b+=f'{t}if {cond()} {{\n{block(d+1,ind+1,loop)}{t}}}\n'
            elif r<.93 and d<2: b+=f'{t}for _ of 0..{R.randint(1,3)} {{\n{block(d+1,ind+1,True)}{t}}}\n'
            elif loop and d: b+=f'{t}if {cond()} {{\n{t}\t{R.choice(["break","continue"])}\n{t}}}\n'
        if d and R.random()<.5: b+=f'{t}return {R.choice(names)}\n'
        if not d: b+=f'{t}return {R.choice(names) if R.random()<.9 else new()}\n'
        del names[had:]
        return b
    s=f'func f{k}_{T} = (int n, {T} from, out {T}) {{\n{block(0,1,False)}}}\n'
    m=f'\tConsole.write_line("f{k}_{T}")\n\tfor n of 0..4 {{\n\t\tvar x = f{k}_{T}(n, {T}(id = {lit()}))\n\t\tshow_{T}(x)\n\t\tx = f{k}_{T}(n + 3, x)\n\t\tshow_{T}(x)\n\t}}\n'
    return s,m
def nest(k):
    T=R.choice(['int','int','float']); f=T=='float'
    num=lambda: f'{R.randint(-2,6)}'+('.0' if f else '')
    idx=lambda: R.choice(['v','v','v','v + 1'])
    w=R.choice('aab'); x=R.choice('ab')
    val=lambda: R.choice(['t','t','best','t + '+num(),x+'.at(v)',num()])
    arm=[f'best = {val()}', f'{w}.set({idx()}, {R.choice(["best","best","best",val()])})']
    if R.random()<.15: arm.reverse()
    if R.random()<.5: arm.append('changed += 1')
    if R.random()<.12: arm.append(f'best = {val()}')
    if R.random()<.1: arm.pop(0)
    arm=[a for a in arm if a!='best = best'] or ['changed += 1']
    c=f't {R.choice(["<","<=",">",">=","==","!="])} {R.choice(["best","best","best",num()])}'
    if R.random()<.2: c+=f' || {x}.at(e) < {num()}'
    pre='' if R.random()<.7 else R.choice([f'{w}.set(e, {num()})',f'{x}.set(v, {num()})','best = '+val(),f'{R.choice("ab")}.set(e, {R.choice("ab")}.at(v))','changed += 2'])
    post='' if R.random()<.7 else R.choice([f'{w}.set(e, {num()})',f'{x}.set(v, {num()})',f'best = {num()}','changed += 2',f'if t == {num()} {{ best = {num()} }}'])
    if f: pre,post=[q.replace('changed += 2','changed += 2') for q in (pre,post)]
    nl='\n'; I='\t\t\t'; fix=lambda q: q.replace('{ ','{'+nl+I+'\t').replace(' }',nl+I+'}')
    s=f'func f{k} = (ref List<{T}> a, ref List<{T}> b, out int) {{\n\tvar changed = 0\n\tvar v = 0\n\twhile v + 1 < a.length && v + 1 < b.length {{\n\t\tvar best = {w}.at({R.choice(["v","v","v","v + 1"])})\n\t\tvar e = {R.choice(["0","v"])}\n\t\twhile e < a.length && e < b.length {{\n{I}const t = {R.choice("ab")}.at(e)\n'
    if pre: s+=I+fix(pre)+nl
    s+=f'{I}if {c} {{\n'+''.join(f'{I}\t{q}\n' for q in arm)+f'{I}}}\n'
    if post: s+=I+fix(post)+nl
    s+=f'{I}e += 1\n\t\t}}\n'+R.choice(['',f'\t\t{x}.set(v, best)\n'])+f'\t\tv += 1\n\t}}\n\treturn changed\n}}\n'
    g='floats' if f else 'ints'
    m=f'\tConsole.write_line("f{k}")\n\tfor n of 0..5 {{\n\t\tvar a = {g}(n * 3 + 1, {R.randint(1,99)})\n\t\tvar b = {g}(n * 3 + {R.randint(0,2)}, {R.randint(1,99)})\n\t\tconst r = f{k}(ref a, ref b)\n\t\tConsole.write_line("\\{{r}}")\n\t\tshow_{"f" if f else "i"}(a)\n\t\tshow_{"f" if f else "i"}(b)\n\t}}\n'
    return s,m
def twos(k):
    F='xyzw'; num=lambda: R.choice(['0.0','1.0','2.0','-1.0','0.5','1.5','3.0'])
    size=R.choice([2,3,4]); lst=R.random()<.4; T='List<P>' if lst else f'P[{size}]'
    vs=[f'v{j}' for j in range(R.randint(0,3))]; loc=[]; idx=['i','i','i']+(['j','j'] if R.random()<.6 else [])
    two='j' in idx; G=['ps']*3+(['qs'] if R.random()<.4 else [])
    place=lambda f: f'{R.choice(G)}.at({R.choice(idx)}).{f}'
    # one shape of sum, for two or three fields: each leaf is a field, a local of each, or the same thing for all
    def shape(d):
        r=R.random()
        if d==0 or r<.25:
            r=R.random()
            if r<.5:
                q=(R.choice(G),R.choice(idx)); return lambda f: f'{q[0]}.at({q[1]}).{f}'
            if r<.65 and groups:
                g=R.choice(groups); return lambda f: f'{g}_{f}' if f in 'xy' else f'{g}_x'
            if r<.85 and (vs or loc):
                v=R.choice(vs+loc); return lambda f: v
            if r<.95: n=num(); return lambda f: n
            return lambda f: place(R.choice(F))
        a,b=shape(d-1),shape(d-1); o=R.choice('+-**/') if R.random()<.95 else None
        return (lambda f: f'({a(f)} {o} {b(f)})') if o else (lambda f: f'({a(f)} {R.choice("+-*")} {b(f)})')
    groups=[]; I='\t\t' + ('\t' if two else ''); body=''
    for _ in range(R.randint(2,7)):
        r=R.random(); g=f'g{len(groups)}'
        if r<.3:
            e=shape(2); order=['x','y'] if R.random()<.8 else ['y','x']
            body+=''.join(f'{I}const {g}_{f} = {e(f)}\n' for f in order); groups.append(g)
        elif r<.45 and groups:
            a=R.choice(groups); b=R.choice([a,a,R.choice(groups)]); n=f'd{len(loc)}'
            extra=R.choice(['',f' + {place("z")} * {place("z")}'])
            body+=f'{I}const {n} = {a}_x * {b}_x {R.choice("++-")} {a}_y * {b}_y{extra}\n'; loc.append(n)
        elif r<.55 and vs: body+=f'{I}{R.choice(vs)} = {shape(1)("x")}\n'
        elif r<.62 and len(vs)>1: body+=f'{I}{vs[0]} = {vs[1]}\n'
        elif r<.67 and vs: v=R.choice(vs); body+=f'{I}if {v} {R.choice("<>")} {num()} {{\n{I}\t{v} = {shape(0)("y")}\n{I}}}\n'
        else:
            e=shape(2); q=(R.choice(G),R.choice(idx)); fs_=R.choice(['xy','xy','xyz','zw','xyzw','yz','yx']); opn=R.choice([' =',' =',' +=',' -='])
            body+=''.join(f'{I}{q[0]}.at({q[1]}).{f}{opn} {e(f)}\n' for f in fs_)
    n_='ps.length' if lst else str(size); m_='qs.length' if lst else str(size)
    lim=(lambda v: f'{v} < ps.length && {v} < qs.length') if lst else (lambda v: f'{v} < {size}')
    s=f'func f{k} = (ref {T} ps, ref {T} qs, out float) {{\n'+''.join(f'\tvar {v} = {num()}\n' for v in vs)
    if two: s+=f'\tvar i = 0\n\twhile {lim("i")}; i += 1 {{\n\t\tvar j = {R.choice(["0","i","i + 1"])}\n\t\twhile {lim("j")}; j += 1 {{\n{body}\t\t}}\n\t}}\n'
    else: s+=f'\tvar i = 0\n\twhile {lim("i")}; i += 1 {{\n{body}\t}}\n'
    s+=f'\treturn {" + ".join(vs) if vs else num()}\n}}\n'
    mk=lambda q: f'P({", ".join(str(R.randint(-4,6))+R.choice([".0",".5"]) for _ in range(4))})'
    m=f'\tConsole.write_line("f{k}")\n'
    if lst:
        for v in 'ab': m+=f'\tvar {v}{k} = List<P>()\n'+''.join(f'\t{v}{k}.push({mk(0)})\n' for _ in range(R.randint(1,5)))
    else:
        for v in 'ab': m+=f'\tvar {T} {v}{k} = [{", ".join(mk(0) for _ in range(size))}]\n'
    m+=f'\tshow_n(f{k}(ref a{k}, ref b{k}))\n\tshow_n(f{k}(ref b{k}, ref a{k}))\n'
    for v in 'ab': m+=f'\tfor p of {v}{k} {{\n\t\tshow_n(p.x)\n\t\tshow_n(p.y)\n\t\tshow_n(p.z)\n\t\tshow_n(p.w)\n\t}}\n'
    return s,m+'\tConsole.write_line("")\n'
def func(k):
    if options.kind == 'twos': return twos(k)
    if options.kind == 'nest': return nest(k)
    if options.kind == 'rec': return rec(k)
    if options.kind == 'made': return made(k)
    if options.kind == 'pairs': return pairs(k)
    fl=R.random()<.5; T='float' if fl else 'int'; names='abc'[:R.randint(1,3)]; lo=R.choice([0,1,1]); hi=R.choice([0,0,1])
    num=lambda: f'{R.choice([0,1,2,3,-1,.5,1.5,10])*1.0}' if fl else str(R.choice([0,1,2,3,5,-1,7,100]))
    vs=[f'v{j}' for j in range(R.randint(0,3))]; loc=[]
    def at():
        o=['i']*3+(['i - 1']*2 if lo else [])+(['i + 1'] if hi else [])
        return f'{R.choice(names)}.at({R.choice(o)})'
    def atom(): return R.choice([at,at,num,lambda:R.choice(vs+loc) if vs+loc else at(),lambda:'(i as float)' if fl else 'i'])()
    def ex(d=2):
        if d==0 or R.random()<.3: return atom()
        return f'({ex(d-1)} {R.choice("+-*" if fl else "+-*&^")} {ex(d-1)})'
    def cond():
        c=lambda:f'{ex(1)} {R.choice(["<","<=",">",">=","==","!="])} {ex(1)}'
        r=R.random(); return c() if r<.65 else (f'{c()} || {c()}' if r<.85 else f'{c()} && {c()}')
    def store():
        o=['i']*4+(['i - 1'] if lo else [])+(['i + 1'] if hi else []); ix=R.choice(o)
        e=ex()
        if not fl: e=f'({e}) % 100003'
        return f'{R.choice(names)}.set({ix}, {e})'
    def setv():
        v=R.choice(vs); e=ex(1); return f'{v} = {e}' if fl else f'{v} = ({e}) % 10007'
    def stmt(d,ind):
        r=R.random(); t='\t'*ind
        if r<.42 and d<2:
            s=f'{t}if {cond()} {{\n'+''.join(stmt(d+1,ind+1) for _ in range(R.randint(1,3)))+t+'}'
            if R.random()<.25: s+=' else {\n'+stmt(2,ind+1)+t+'}'
            return s+'\n'
        if r<.55 and vs and d<2:
            v=R.choice(vs); e=ex(1); op=R.choice('<>'); return f'{t}if {e} {op} {v} {{\n{t}\t{v} = {e}\n{t}}}\n'
        if r<.7 and vs: return t+setv()+'\n'
        if r<.8 and d==0:
            n=f'c{len(loc)}'; s=f'{t}const {n} = {ex(1)}\n'; loc.append(n); return s
        return t+store()+'\n'
    body=''.join(stmt(0,2) for _ in range(R.randint(1,6)))
    used=[v for v in vs]; conds=' && '.join(f'i{" + 1" if hi else ""} < {n}.length' for n in names)
    s=f'func f{k} = ({", ".join(f"ref List<{T}> {n}" for n in names)}, out {T}) {{\n'
    for v in vs: s+=f'\tvar {v} = {num()}\n'
    s+=f'\tvar i = {lo}\n\twhile {conds}; i += 1 {{\n{body}\t}}\n\treturn {" + ".join(vs) if vs else num()}\n}}\n'
    m=f'\tConsole.write_line("f{k}")\n\tfor n of 0..6 {{\n'
    for q,n in enumerate(names): m+=f'\t\tvar {n} = {"floats" if fl else "ints"}(n * 3 + {R.randint(0,2)}, {R.randint(1,99)})\n'
    m+=f'\t\tconst r = f{k}({", ".join("ref "+n for n in names)})\n\t\tConsole.write_line("\\{{r}}")\n'
    for n in names: m+=f'\t\tshow_{"f" if fl else "i"}({n})\n'
    return s,m+'\t}\n'
H='''import System
var count = 0
struct P {
	var float x
	var float y
	var float z
	var float w
}
struct S {
	var id = 0
	var a = 1
	var b = 2
}
mv struct N {
	var id = 0
	var a = 1
	var b = 2
	mv string name = ""
	mv List<int> items = List<int>()
	mv Box<N>? next = null
	func #destroy = (ref self {}) {
		Console.write_line("gone \\{self.id} \\{self.a} \\{self.b} \\{self.name} \\{self.items.length}")
	}
}
func show_S = (S s) {
	Console.write_line("\\{s.id} \\{s.a} \\{s.b}")
}
func show_N = (N s) {
	Console.write_line("\\{s.id} \\{s.a} \\{s.b} \\{s.name} \\{s.next?.id ?? -1}")
	show_i(s.items)
}
func show_n = (float a) {
	Console.write(if a == a -> "\\{a} " else -> "nan ")
}
func floats = (int n, int seed, out List<float>) {
	var made = List<float>()
	var x = seed
	const zero = 0.0
	for i of 0..n {
		x = (x * 37 + 11) % 101
		made.push(if x % 13 == 0 -> zero / zero else -> ((x % 9) as float) - 3.0)
	}
	return made
}
func ints = (int n, int seed, out List<int>) {
	var made = List<int>()
	var x = seed
	for i of 0..n {
		x = (x * 37 + 11) % 101
		made.push(x % 12 - 4)
	}
	return made
}
func show_f = (List<float> a) {
	for i of 0..a.length {
		Console.write(if a.at(i) == a.at(i) -> "\\{a.at(i)} " else -> "nan ")
	}
	Console.write_line("")
}
func show_i = (List<int> a) {
	for i of 0..a.length {
		Console.write("\\{a.at(i)} ")
	}
	Console.write_line("")
}
'''
n=bad=ok=0
while time.time()<end and bad<4:
    fs=[func(k) for k in range(25)]
    def build(fs,out,*o):
        open(D+'p.nm','w').write(H+''.join(f for f,_ in fs)+'pub func main = () {\n'+''.join(m for _,m in fs)+'}\n')
        return subprocess.run([NOMEN,'build','--in',D+'p.nm','--out',D+out,*o],capture_output=True,text=True)
    b=build(fs,'x0')
    while b.returncode:   # leave out those that aren't allowed
        L=open(D+'p.nm').read().split('\n'); badf=set()
        for l in re.findall(r'p\.nm:(\d+)',b.stderr+b.stdout):
            k=int(l)-1
            while k>=0 and not re.match(r'func f\d+(_\w)? ',L[k]): k-=1
            if k>=0: badf.add(re.match(r'func (f\d+(?:_\w)?) ',L[k])[1])
        if not badf: print(b.stderr[:600]+b.stdout[:600]); sys.exit(1)
        fs=[x for x in fs if x[0].split(' ')[1] not in badf]
        if not fs: break
        b=build(fs,'x0')
    if not fs: continue
    r=build(fs,'x1','--release',*(['--arch',options.arch] if options.arch else []))
    if r.returncode: print('REFUSED',r.stderr[:500]); bad+=1; continue
    env={**os.environ,'MallocScribble':'1','MallocPreScribble':'1'}; A,Z=[subprocess.run([D+x],capture_output=True,text=True,timeout=20,env=env) for x in ('x0','x1')]; n+=1; ok+=len(fs)
    if A.stdout!=Z.stdout or A.returncode!=Z.returncode:
        bad+=1; w='?'
        for p,q in zip(A.stdout.split('\n'),Z.stdout.split('\n')):
            if p.startswith('f'): w=p
            if p!=q: break
        print('DIFFERS',w,repr(p),repr(q)); print(next(f for f,_ in fs if f.startswith(f'func {w} '))); os.replace(D+'p.nm',D+f'bad{bad}.nm')
print(n,'programs',ok,'functions',bad,'bad', 'in '+D if bad else '')
sys.exit(1 if bad else 0)
