#!/usr/bin/env python3
# stops.py [-n COUNT] [-v] [filter]: step through test programs in lldb, made by nomenf and by the current compiler: do they stop at the same
# lines, and do their variables have the same values there? (Runs itself inside lldb as `stops.py --in-lldb PROGRAM SOURCE`.)
import json, os, re, subprocess, sys
here = os.path.dirname(os.path.abspath(__file__))

def watch(program, source):
    import lldb
    d = lldb.SBDebugger.Create()
    d.SetAsync(False)
    t = d.CreateTarget(program)
    name = os.path.basename(source)
    lines = open(source).read().split('\n')
    for i in range(1, len(lines) + 1):
        b = t.BreakpointCreateByLocation(name, i)
        # (One that moved to the next line with code is there twice.)
        for k in range(b.GetNumLocations()):
            if b.GetLocationAtIndex(k).GetAddress().GetLineEntry().GetLine() != i:
                t.BreakpointDelete(b.GetID())
                break
    out = open(os.devnull, 'r+')
    info = t.GetLaunchInfo()
    for fd in (1, 2):
        info.AddOpenFileAction(fd, os.devnull, False, True)
    info.AddOpenFileAction(0, os.devnull, True, False)
    err = lldb.SBError()
    p = t.Launch(info, err)
    stops = []
    def show(v, deep=0):
        kind = v.GetTypeName() or ''
        if kind in ('string', 'view string', 'nomen_string'):
            n = v.GetChildAtIndex(1).GetValueAsSigned()
            at = v.GetChildAtIndex(0).GetValueAsUnsigned()
            if n == 0: return '""'
            if n < 0 or n > 10000: return '?'
            e = lldb.SBError()
            got = p.ReadMemory(at, n, e)
            return json.dumps(got.decode('utf8', 'replace')) if got else '?'
        if v.GetNumChildren() and deep < 3 and not v.GetType().IsPointerType():
            return '{' + ', '.join(f'{v.GetChildAtIndex(i).GetName()}={show(v.GetChildAtIndex(i), deep + 1)}' for i in range(min(v.GetNumChildren(), 8))) + '}'
        if v.GetType().IsPointerType(): return 'pointer'
        return str(v.GetValue())
    while p.GetState() == lldb.eStateStopped and len(stops) < 150:
        f = p.GetSelectedThread().GetFrameAtIndex(0)
        if p.GetSelectedThread().GetStopReason() not in (lldb.eStopReasonBreakpoint,):
            stops.append(['reason', p.GetSelectedThread().GetStopReason()])
            break
        have = {}
        for v in f.GetVariables(True, True, False, True):
            have.setdefault(v.GetName(), show(v))
        callers = []
        for i in range(p.GetSelectedThread().GetNumFrames()):
            n = p.GetSelectedThread().GetFrameAtIndex(i).GetLineEntry()
            if n.IsValid() and n.GetFileSpec().GetFilename() == name:
                callers.append(n.GetLine())
        stops.append([callers, have])
        p.Continue()
    p.Kill()
    print('STOPS ' + json.dumps(stops), flush=True)

if len(sys.argv) > 1 and sys.argv[1] == '--in-lldb':
    watch(*sys.argv[2:4])
    os._exit(0)

os.chdir(here + '/../build')
args = sys.argv[1:]
count, loud = 60, '-v' in args
if '-n' in args:
    i = args.index('-n'); count = int(args[i + 1]); del args[i:i + 2]
only = [a for a in args if a != '-v']
lldb_path = subprocess.run(['lldb', '-P'], capture_output=True, text=True).stdout.strip()
python = subprocess.run(['xcrun', '-f', 'python3'], capture_output=True, text=True).stdout.strip()
env = {**os.environ, 'PYTHONPATH': lldb_path}
names = [l.split()[1] for l in open('suite.keep') if l.startswith('ok ') and (not only or re.search(only[0], l))]
names = [names[i * len(names) // count] for i in range(count)] if len(names) > count else names
from concurrent.futures import ThreadPoolExecutor
os.makedirs('st', exist_ok=True)

def stops(program, source):
    try:
        got = subprocess.run([python, here + '/stops.py', '--in-lldb', program, source], capture_output=True, text=True, env=env, timeout=40)
    except subprocess.TimeoutExpired:
        return None
    for l in got.stdout.split('\n'):
        if l.startswith('STOPS '): return json.loads(l[6:])
    return None

def one(n):
    source = f'tests/{n}/src/main.nm'
    a, b = f'{os.getcwd()}/st/{n}.a', f'{os.getcwd()}/st/{n}.b'
    keep = f'st/{n}.json'
    if not os.path.exists(keep):
        subprocess.run(f'ulimit -s 65520; ../../build/work/pall/compiler_o2 build --arch aarch64 --in {source} --out {a}', shell=True, capture_output=True)
        want = stops(a, source) if os.path.exists(a) else None
        json.dump(want, open(keep, 'w'))
    want = json.load(open(keep))
    subprocess.run(['./nomenf', 'target', source, '-o', b], capture_output=True)
    return n, want, stops(b, source) if os.path.exists(b) else None

total = {'same lines': 0, 'other lines': 0, 'no stops': 0}
values = {'same': 0, 'other': 0, 'missing': 0, 'extra': 0}
with ThreadPoolExecutor(5) as pool:
    for n, want, got in pool.map(one, names):
        if not want or got is None:
            total['no stops'] += 1
            if loud: print(n, 'no stops', want is None, got is None)
            continue
        same = [w[0] for w in want] == [g[0] for g in got]
        total['same lines' if same else 'other lines'] += 1
        if loud and not same:
            print(n, '\n   wants', [w[0] for w in want][:30], '\n   has  ', [g[0] for g in got][:30])
        # Compare those with the same callers, in order.
        k = 0
        seen = set()
        for w in want:
            j = k
            while j < len(got) and got[j][0] != w[0]: j += 1
            if j == len(got): continue
            k = j + 1
            if not isinstance(w[1], dict) or not isinstance(got[j][1], dict): continue
            for name, v in w[1].items():
                if 'None' in v or v == 'pointer' or v == '?': continue
                v = re.sub(r'(ptr|data|items|code|env|value)=(pointer|\d+)', r'\1=p', v)
                if name.startswith('_'): continue
                h = got[j][1].get(name)
                h = h and re.sub(r'(ptr|data|items|code|env|value)=(pointer|\d+)', r'\1=p', h)
                if (h is None or h == 'None') and (len(w[0]), name) not in seen: seen.add((len(w[0]), name)); continue  # (Here from its own line on.)
                seen.add((len(w[0]), name))
                m = re.match(r'\{length=\d+, items=(\{\}|\{\[0\]=.*)\}$', v)
                if m: v = m[1]
                if h is None or h == 'None': what = 'missing'
                elif h == v: what = 'same'
                else: what = 'other'
                values[what] += 1
                if loud and what != 'same': print(f'   {n}:{w[0][:1]} {name}: wants {v[:100]} has {str(h)[:100]}')
print(total, values)
