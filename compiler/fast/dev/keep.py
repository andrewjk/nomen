#!/usr/bin/env python3
# keep.py LIST DIR PREFIX NAME…: put programs of a list (`== name`, then the program) in dev/unsafe
import re, sys
out = {}
for l in open(sys.argv[1]):
    m = re.match(r'== (\w+)$', l)
    if m: cur = m[1]; out[cur] = ''
    else: out[cur] += l
for k in sys.argv[4:]:
    open(f'../dev/{sys.argv[2]}/{sys.argv[3]}{k}.nm', 'w').write('import System\n' + out[k])
