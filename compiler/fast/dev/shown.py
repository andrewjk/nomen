#!/usr/bin/env python3
"""shown.py edit: make build/shown, a copy of core with library/shown.txt's lines in it, to work on.
shown.py save: write library/shown.txt again, from how build/shown differs from core.
Those are the rules (and the odd test) that show the library's own code is right, which the current compiler can't read or
check. library.mjs puts them in."""
import difflib, glob, os, shutil, sys
os.chdir(os.path.dirname(os.path.abspath(__file__)) + '/../build')
CORE, MINE, LIST = '../../../core', 'shown', '../library/shown.txt'


def parts():
    """(file, lines before, lines after)"""
    file, was, now = '', [], []
    for l in open(LIST).read().split('\n') if os.path.exists(LIST) else []:
        if l[:1] == '-' and not now:
            was.append(l[1:])
            continue
        if l[:1] == '+':
            now.append(l[1:])
            continue
        if was:
            yield file, was, now
        was, now = [l[1:]] if l[:1] == '-' else [], []
        if l.startswith('== '):
            file = l[3:]
    if was:
        yield file, was, now


if sys.argv[1:] == ['edit']:
    shutil.rmtree(MINE, ignore_errors=True)
    shutil.copytree(CORE, MINE)
    changes = {}
    for file, was, now in parts():
        text = '\n' + open(f'{CORE}/System/{file}.nm').read()
        old = '\n' + '\n'.join(was) + '\n'
        if text.count(old) != 1:
            sys.exit(f'shown.py: {file} no longer has (once):\n' + '\n'.join(was))
        changes.setdefault(file, []).append((text.index(old), len(old), ''.join(x + '\n' for x in now)))
    for file, list_ in changes.items():
        text = '\n' + open(f'{CORE}/System/{file}.nm').read()
        for at, length, now in sorted(list_, reverse=True):
            text = text[:at + 1] + now + text[at + length:]
        open(f'{MINE}/System/{file}.nm', 'w').write(text[1:])
elif sys.argv[1:] == ['save']:
    out = ["# Lines of the library that are different for the fast compiler, so that it can show they are right: dev/shown.py.\n"]
    for path in sorted(glob.glob(f'{MINE}/System/**/*.nm', recursive=True)):
        name = path[len(MINE) + 8:-3]
        a, b = open(f'{CORE}/System/{name}.nm').read().split('\n'), open(path).read().split('\n')
        if a == b:
            continue
        out.append(f'\n== {name}\n')
        text = '\n' + '\n'.join(a) + '\n'
        blocks = []
        for tag, i, j, k, l in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
            if tag == 'equal':
                continue
            # lines around it until what is replaced is there once
            while i == j or text.count('\n' + '\n'.join(a[i:j]) + '\n') != 1 or not any(x.strip() for x in a[i:j]):
                if i > 0 and (not blocks or i > blocks[-1][1]):
                    i, k = i - 1, k - 1
                else:
                    j, l = j + 1, l + 1
            if blocks and i < blocks[-1][1]:
                i, k = blocks[-1][0], blocks[-1][2]
                blocks.pop()
            blocks.append([i, j, k, l])
        for i, j, k, l in blocks:
            out += [f'-{x}\n' for x in a[i:j]] + [f'+{x}\n' for x in b[k:l]] + ['\n']
    open(LIST, 'w').write(''.join(out).rstrip('\n') + '\n')
    print(len(out), 'lines')
else:
    sys.exit(__doc__)
