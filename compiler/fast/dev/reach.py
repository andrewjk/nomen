#!/usr/bin/env python3
"""reach.py <function> <global>: how a function of the compiler comes to change a global: the shortest way of calls."""
import re, sys, glob, os, collections
os.chdir(os.path.dirname(os.path.abspath(__file__)) + '/../src')
start, what = sys.argv[1:3]
bodies = {}
for f in glob.glob('*.nm'):
    t = re.sub(r'//.*|/\*\*.*?\*\*/', '', open(f).read(), flags=re.S if False else 0)
    at = [(m.start(), m.group(1)) for m in re.finditer(r'^(?:pub |inline )*func (\w+) = ', t, re.M)]
    for (a, n), b in zip(at, [x[0] for x in at[1:]] + [len(t)]): bodies[n] = t[a:b]
changes = re.compile(r'\b%s\b(\.(push|set|cut|pop|fill_to|clear|append)\w*\(| [-+*/]?= )|ref %s\b' % (what, what))
queue, before = collections.deque([start]), {start: None}
while queue:
    n = queue.popleft()
    if n != start and changes.search(bodies[n]):
        way = []
        while n: way.append(n); n = before[n]
        print(' > '.join(reversed(way))); break
    for m in re.findall(r'\b(\w+)\(', bodies[n].split('\n', 1)[-1] if '=>' not in bodies[n] else bodies[n]):
        if m in bodies and m not in before: before[m] = n; queue.append(m)
else: print('never')
