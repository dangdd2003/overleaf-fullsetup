"""Does to the project what the compile service does before each compile: it
writes every source again and removes results. Saved pages must survive that."""
import os
import sys
import time

sys.path.insert(0, '/harness')
sys.argv = ['gate', 'paper', sys.argv[1], '0', '1']
import gate  # noqa: E402
import gen  # noqa: E402

gate.WORK = W = '/compile'
os.umask(0)
f = gate.CompilerInit()
bad = []
KEEP = ('.pdf', '.dpth', '.md5', '.aux')
GONE = ('output.synctex.gz', 'output.pdf', 'output.log', 'output.xdv')


def rewrite(names, new):
    for n in names:
        p = W + '/' + n
        b = open(p, 'rb').read()
        open(p + ('~' if new else ''), 'wb').write(b)
        if new:
            os.rename(p + '~', p)


def remove_results(src):  # as isExtraneousFile in ResourceWriter.js
    for n in os.listdir(W):
        if n not in src and (n in GONE or not n.startswith('output.') and not n.endswith(KEEP)):
            os.unlink(W + '/' + n)


def change(name):
    p = W + '/' + name
    lines = open(p).read().split('\n')
    k = max(i for i, l in enumerate(lines) if l[:1].isupper() and len(l.split(' ')) > 6)
    w = lines[k].split(' ')
    w[4] = 'chg%d' % (time.time_ns() % 9999)
    lines[k] = ' '.join(w)
    open(p, 'w').write('\n'.join(lines))


def page(n, limit, what):
    r, t = f.ask('page', n)
    ok = r[0] == 'page' and t < limit
    print('   %-34s %s %.0f ms %s %s' % (what, r[:2], 1000 * t, f.ask('status')[0][2], 'ok' if ok else 'BAD'), flush=True)
    if not ok:
        bad.append(what)


for kind in ('paper', 'thesis', 'packages', 'probe', 'writes'):
    for x in os.listdir(W):
        os.unlink(W + '/' + x)
    body = gen.make(kind if kind in ('thesis', 'packages') else 'paper', W, 7, gate.engine, full=True)
    src = open(W + '/main.tex').read()
    if kind == 'probe':  # files that are looked at but not read, and an own class
        cls = open(os.popen('kpsewhich article.cls').read().strip()).read()
        open(W + '/own.cls', 'w').write(cls.replace('{article}', '{own}'))
        open(W + '/extra.dat', 'w').write('x\n')
        src = src.replace('{article}', '{own}').replace(
            r'\begin{document}', '\\IfFileExists{refs.bib}{}{}\\IfFileExists{extra.dat}{}{}\n\\begin{document}')
    if kind == 'writes':  # results with other names than the output
        src = src.replace(r'\begin{document}', '\\usepackage{comment}\\newwrite\\foo\n\\begin{document}\n'
                          '\\immediate\\openout\\foo=foo.txt \\immediate\\write\\foo{x}\n\\begin{comment}\nhidden\n\\end{comment}')
    open(W + '/main.tex', 'w').write(src)
    open(W + '/.project-sync-state', 'w').write('0')
    names = [x for x in os.listdir(W)]
    full = gate.latexmk(True)
    f.ask('full', *full)
    n = gate.pages(W + '/output.pdf')
    at = max(2, n - 2)
    _, slow = f.ask('page', at)
    limit = 1
    print(kind, gate.engine, 'pages', n, 'first page command %.0f ms' % (1000 * slow))
    if kind == 'writes':
        remove_results(names)
        if gate.engine == 'lualatex':  # TeX Live lists the directory, so the file names count
            r = f.ask('page', at)[0]
            print('   results removed', r, 'ok' if r == ['normal', 'changed: file list'] else 'BAD')
            if r[0] != 'normal':
                bad.append('results removed')
            continue
        change(body[-1])
        page(at, 9, 'results removed, one change')
        for _ in range(2):
            r = f.ask('finish')[0]
            print('   finish has to ask for latexmk', r, 'ok' if r[:2] == ['done', '1'] else 'BAD')
            if r[:2] != ['done', '1']:
                bad.append('rerun after results were removed')
        f.ask('full', *full)
        open(W + '/foo.txt', 'w').write('other\n')
        r = f.ask('page', at)[0]
        print('   a result was changed', r, 'ok' if r[0] == 'normal' else 'BAD')
        if r[0] != 'normal':
            bad.append('changed result')
        continue
    change(body[-1])
    page(at, 9, 'change')
    for what, which, new in (('all in place', names, False), ('all new inodes', names, True),
                             ('class, sty, bib', [x for x in names if x.endswith(('.sty', '.bib', '.cls'))], False)):
        time.sleep(.1)
        rewrite(which, new)
        open(W + '/.project-sync-state', 'w').write(what)
        if gate.engine != 'lualatex' or kind != 'packages':  # it has an index file, see below
            remove_results(names)
        page(at, limit, what + ', no change')
        change(body[-1])
        page(at, limit, what + ', one change')
    for k in (n, 1, at):
        page(k, 9, 'scroll to %d' % k)
    change(body[-1])
    page(at, limit, 'one change after scrolling')
    if kind == 'probe':
        open(W + '/extra.dat', 'w').write('y\n')
        r = f.ask('page', at)[0]
        print('   a file that was looked at changed', r, 'ok' if r[0] == 'normal' else 'BAD')
        if r[0] != 'normal':
            bad.append('changed file that was looked at')
print('BAD' if bad else 'ALL OK', bad, flush=True)
f.s.close()
