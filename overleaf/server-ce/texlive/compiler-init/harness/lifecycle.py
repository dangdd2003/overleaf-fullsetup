"""Runs inside a supervised container: process and limit checks. It runs as root,
because the supervisor kills every process of its own user."""
import os
import random
import sys
import time

sys.path.insert(0, '/harness')
sys.argv = ['gate', 'thesis', sys.argv[1], '0', '1']
import gate  # noqa: E402
import gen  # noqa: E402

gate.WORK = '/compile'
bad = []


def procs():
    out = {}
    for p in os.listdir('/proc'):
        if p.isdigit() and int(p) not in (os.getpid(), os.getppid()):
            try:
                st = open('/proc/%s/stat' % p).read().rsplit(')', 1)
                out[int(p)] = (st[0].split('(', 1)[1], st[1].split()[0])
            except OSError:
                pass
    return {k: v for k, v in out.items() if v[0] not in ('sh', 'python3') or k == 1}


def expect(what, saved):
    for _ in range(40):
        p = procs()
        if len(p) == 1 + saved:
            break
        time.sleep(.05)
    ok = len(p) == 1 + saved
    print('%-34s %d processes %s' % (what, len(p), 'ok' if ok else 'BAD %s' % p), flush=True)
    if not ok:
        bad.append(what)


def saved():
    s = f.ask('status')[0]
    return 0 if s[2] == '-' else len(s[2].split(','))


os.umask(0)
files = gen.make('thesis', '/compile', 1, gate.engine)
f = gate.CompilerInit()
cmd = gate.latexmk(True)
print(f.ask('full', *cmd))
expect('after the full run', saved())
rnd = random.Random(1)
for i in range(25):  # each edit overtakes the previous run at a random moment
    gen.edit(rnd, '/compile', files, i)
    f.send(*(('page', rnd.randrange(1, 170)) if i % 3 else ('finish',)))
    time.sleep(rnd.random() * .8)
    f.send('cancel')
    while f.read() != ['ok']:
        pass
expect('25 overtaken runs', saved())
print(f.ask('full', *cmd))
s = open('/compile/ch3.tex').read()
open('/compile/ch3.tex', 'w').write(s + '\n\\section{Late}\\label{sec:late}\n')
flags = [f.ask('finish')[0][1] for _ in range(2)] + [f.ask('full', *cmd)[0][1], f.ask('finish')[0][1]]
print('rerun stays set until a full run', flags, 'ok' if flags == ['1', '1', '0', '0'] else 'BAD')
if flags != ['1', '1', '0', '0']:
    bad.append('rerun flag')
print(f.ask('page', 120), f.ask('status')[0])
victim = max(p for p, v in procs().items() if p != 1)
open('/ctl/kill', 'w').write(str(victim))  # lifecycle.sh does it
time.sleep(2)
expect('a saved page was killed', saved())
print(f.ask('page', 120), f.ask('finish'))
expect('after that', saved())
print(f.ask('drop'))
expect('drop', 1)
print(f.ask('full', *cmd), f.ask('free'), f.ask('page', 3))
expect('free', 0)
# one that detached itself, as a compile of a user can do
print(f.ask('full', 'sh', '-c', 'setsid sleep 300 >/dev/null 2>&1 & sleep .3'))
expect('left behind by a full run', 0)
print(f.ask('full', *cmd))
f.send('full', *cmd)
time.sleep(1.5)
f.send('cancel')
while f.read() != ['ok']:
    pass
expect('full run cancelled', 0)
print(f.ask('page', 3))
print(f.ask('full', *cmd))
print(open('/proc/%d/limits' % max(procs())).read().split('\n')[1])
cpu = [open('/proc/%d/stat' % p).read().rsplit(')', 1)[1].split()[11:13] for p in procs()]
print('cpu ticks used per process', cpu)
open('/compile/main.tex', 'a').close()
s = open('/compile/ch9.tex').read()
open('/compile/ch9.tex', 'w').write(s + '\n\\def\\loop{\\loop}\\loop\n')
t = time.time()
print('endless loop:', f.ask('page', 9999), '%.1f s' % (time.time() - t))
expect('after an endless loop', saved())

# What the app sees for documents and compilers that are not supported.
open('/compile/t.tex', 'w').write('\\documentclass{article}\\begin{document}x\\newpage y\\end{document}\n')
open('/compile/bad.tex', 'w').write('\\documentclass{article}\\stop\n')
open('/compile/ini.tex', 'w').write('\\let\\AddToHook\\undefined\\dump\n')
f.ask('full', 'pdftex', '-ini', '-interaction=batchmode', '-jobname=old', '&pdflatex', 'ini.tex')
E = ['/compiler-init/compiler-init', 'engine']
O = ['-interaction=batchmode', '-jobname=output']
for what, argv, want in (
        ('LaTeX without hooks', E + ['pdflatex', '-fmt=old'] + O + ['t.tex'], 'unsupported LaTeX: older than 2020-10-01'),
        ('compiler latex', E + ['latex'] + O + ['t.tex'], 'unsupported compiler: latex'),
        ('compiler latex, not wrapped', ['latex'] + O + ['t.tex'], 'the engine was not run'),
        ('no \\begin{document}', E + ['pdflatex'] + O + ['bad.tex'], None),
        ('supported', E + ['pdflatex'] + O + ['t.tex'], 'ok')):
    r = f.ask('full', *argv)[0], f.ask('status')[0], f.ask('page', 1)[0], f.ask('finish')[0]
    ok = want is None or r[1][4] == want and (want == 'ok' or r[2] == ['normal', want])
    print('%s: %s %s' % (what, r, 'ok' if ok else 'BAD'))
    if not ok:
        bad.append(what)
print('BAD' if bad else 'ALL OK', bad, flush=True)
f.s.close()
