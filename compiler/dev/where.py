#!/usr/bin/env python3
# where.py PROGRAM ARGS…: run on Linux, where a program made with `--names` crashes: the function, and those that called it.
import ctypes, os, struct, sys, signal
libc = ctypes.CDLL(None, use_errno=True)
libc.ptrace.argtypes = [ctypes.c_long, ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p]
libc.ptrace.restype = ctypes.c_long
pid = os.fork()
if pid == 0:
    libc.ptrace(0, 0, None, None)
    os.execv(sys.argv[1], sys.argv[1:])
while True:
    _, status = os.waitpid(pid, 0)
    if os.WIFEXITED(status) or os.WIFSIGNALED(status):
        print('ended', status); sys.exit()
    sig = os.WSTOPSIG(status)
    if sig in (signal.SIGSEGV, signal.SIGBUS, signal.SIGILL, signal.SIGABRT, signal.SIGTRAP) and not (sig == signal.SIGTRAP and not globals().get('started')):
        break
    started = True
    libc.ptrace(7, pid, None, None if sig == signal.SIGTRAP else sig)
regs = (ctypes.c_uint64 * 34)()
class Vec(ctypes.Structure): _fields_ = [('at', ctypes.c_void_p), ('size', ctypes.c_size_t)]
v = Vec(ctypes.cast(regs, ctypes.c_void_p), 272)
libc.ptrace(0x4204, pid, 1, ctypes.byref(v))
info = (ctypes.c_uint64 * 16)()
libc.ptrace(0x4202, pid, None, info)
maps = open(f'/proc/{pid}/maps').read().split('\n')
mem = open(f'/proc/{pid}/mem', 'rb', 0)
base = min(int(l.split('-')[0], 16) for l in maps if l.endswith(os.path.realpath(sys.argv[1])))
d = open(sys.argv[1], 'rb').read()
at, n = struct.unpack_from('<Q', d, 40)[0], struct.unpack_from('<H', d, 60)[0]
heads = [struct.unpack_from('<IIQQQQIIQQ', d, at + i * 64) for i in range(n)]
syms = []
for h in heads:
    if h[1] == 2:
        strings = heads[h[6]][4]
        for i in range(h[5] // 24):
            name, _, _, value, _ = struct.unpack_from('<IHHQQ', d, h[4] + i * 24)
            syms.append((value - 0x100000000, d[strings + name:d.index(b'\0', strings + name)].decode()))
syms.sort()
def name(a):
    off = a - base
    best = [s for s in syms if s[0] <= off]
    if not best or off > len(d) or off < 0:
        return next((l for l in maps if '-' in l and int(l.split('-')[0], 16) <= a < int(l.split()[0].split('-')[1], 16)), '?')
    return f'{best[-1][1]} + {off - best[-1][0]}'
print('signal', sig, 'address', hex(info[2]), 'pc', name(regs[32]), 'lr', name(regs[30]), 'sp', hex(regs[31]))
print(' '.join(f'x{i}={regs[i]:x}' for i in range(31)))
fp = regs[29]
for _ in range(12):
    try:
        mem.seek(fp); fp, lr = struct.unpack('<QQ', mem.read(16))
    except Exception: break
    if not lr: break
    print('  from', name(lr))
os.kill(pid, 9)
