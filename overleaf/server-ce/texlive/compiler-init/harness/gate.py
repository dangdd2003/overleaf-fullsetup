"""Runs beside the supervised container, in the same TeX image.

/work and /ctl are the volumes of the supervised container (its /compile and
its control mount). Reference passes run here in /compile, so that every path
in the output is the same.

usage: gate.py <document|fixture:name> <engine> <edits> <seed> [corrupt] [halt] [race]
"""
import gzip
import json
import os
import random
import re
import shutil
import socket
import statistics
import subprocess
import sys
import time

import gen

WORK, REF, CTL = '/work', '/compile', '/ctl'
doc, engine, count, seed = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
corrupt = 'corrupt' in sys.argv
race = 'race' in sys.argv
halt = 'halt' in sys.argv  # as with "stop on first error"
FLAG = {'pdflatex': '-pdf', 'xelatex': '-xelatex', 'lualatex': '-lualatex'}[engine]
OPTS = ['-synctex=1', '-interaction=batchmode', '-recorder', '-jobname=output']
if halt:
    OPTS.insert(0, '-halt-on-error')
if engine == 'xelatex':
    OPTS.insert(0, '-no-pdf')
STATE = ('.aux', '.toc', '.lof', '.lot', '.out', '.nav', '.snm', '.bcf', '.vrb', '.listing', '.idx', '.glo')
main = 'main.tex'
problems, notes = [], []


class CompilerInit:
    def __init__(self):
        self.s = socket.socket(socket.AF_UNIX)
        for _ in range(100):
            try:
                self.s.connect(CTL + '/sock')
                break
            except OSError:
                time.sleep(.05)
        self.s.settimeout(300)
        self.b = b''
        assert self.read() == ['compiler-init', '1']

    def read(self):
        while b'\n' not in self.b:
            got = self.s.recv(65536)
            if not got:
                raise SystemExit('supervisor is gone')
            self.b += got
        line, self.b = self.b.split(b'\n', 1)
        return line.decode().split('\t')

    def send(self, *a):
        self.s.sendall(('\t'.join(map(str, a)) + '\n').encode())

    def ask(self, *a):
        t = time.time()
        self.send(*a)
        r = self.read()
        return r, time.time() - t


def latexmk(init):
    prog = '/compiler-init/compiler-init engine ' + engine + ' %O %S'
    return ['latexmk', '-cd', '-jobname=output', '-auxdir=/compile', '-outdir=/compile', '-synctex=1',
            '-interaction=batchmode', '-time', '-halt-on-error' if halt else '-f', '-r', '/dev/null'] + (
                ['-e', '$%s=q{%s}' % (engine, prog if engine != 'xelatex' else prog.replace('%O', '-no-pdf %O'))] if init else []) + [
                FLAG, '/compile/' + main.replace('.Rtex', '.tex')]


def sync(src, dst):
    """Makes dst equal to src."""
    for name in os.listdir(dst):
        p = os.path.join(dst, name)
        shutil.rmtree(p) if os.path.isdir(p) else os.unlink(p)
    copy_into(src, dst)


def copy_into(src, dst):
    for d, _, fs in os.walk(src):
        to = os.path.join(dst, os.path.relpath(d, src))
        os.makedirs(to, exist_ok=True)
        for f in fs:
            a, b = os.path.join(d, f), os.path.join(to, f)
            shutil.copyfile(a, b)
            st = os.stat(a)
            os.utime(b, ns=(st.st_atime_ns, st.st_mtime_ns))


def wrapper():
    data = open('/compiler-init/compiler-init', 'rb').read()
    at = data.index(b'\\ifx\\AddToHook')
    return data[at:data.index(b'\0', at)].decode()


def full_pass(wrapped):
    """One pass of the engine in REF. Returns (seconds, exit code)."""
    for f in ('output.pdf', 'output.xdv'):
        if os.path.exists(REF + '/' + f):
            os.unlink(REF + '/' + f)
    d, name = os.path.split(main.replace('.Rtex', '.tex'))
    t = time.time()
    r = subprocess.run([engine] + OPTS + (['-output-directory=/compile'] if d else []) + [(wrapper() if wrapped else '') + name], cwd=os.path.join(REF, d),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    if engine == 'xelatex' and os.path.exists(REF + '/output.xdv'):
        subprocess.run(['xdvipdfmx', '-q', '-z', '6', '-i', 'dvipdfmx-unsafe.cfg', '-o', 'output.pdf', 'output.xdv'], cwd=REF)
    return time.time() - t, r.returncode


def read(p):
    try:
        with open(p, 'rb') as f:
            return f.read()
    except OSError:
        return None


def pages(pdf):
    r = subprocess.run(['qpdf', '--show-npages', pdf], capture_output=True, text=True)
    return int(r.stdout or 0)


def render(pdf, first, last, prefix):
    """Pixels of each page."""
    if shutil.which('pdftoppm'):
        procs, step = [], max(1, (last - first + 8) // 8)
        for a in range(first, last + 1, step):
            procs.append(subprocess.Popen(['pdftoppm', '-r', '80', '-f', str(a), '-l', str(min(last, a + step - 1)),
                                           pdf, prefix]))
        for p in procs:
            p.wait()
    else:
        subprocess.run(['gs', '-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=ppmraw', '-r80', '-dFirstPage=%d' % first,
                        '-dLastPage=%d' % last, '-sOutputFile=%s-%%05d.ppm' % prefix, pdf],
                       stdout=subprocess.DEVNULL)
    d = os.path.dirname(prefix)
    out = []
    for f in sorted(os.listdir(d)):
        out.append(read(os.path.join(d, f)))
        os.unlink(os.path.join(d, f))
    return out


def text(pdf, page=None):
    if shutil.which('pdftotext'):
        # Content order for one page: guessing the reading order depends on font
        # metadata, which pdfTeX writes at the end and which differs in a shorter PDF.
        only = ['-raw', '-f', str(page), '-l', str(page)] if page else []
        return subprocess.run(['pdftotext'] + only + [pdf, '-'], capture_output=True).stdout
    only = ['-dFirstPage=%d' % page, '-dLastPage=%d' % page] if page else []
    return subprocess.run(['gs', '-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=txtwrite'] + only + ['-sOutputFile=-', pdf],
                          capture_output=True).stdout


def synctex(p):
    b = read(p)
    return gzip.decompress(b) if b else None


def shot():
    shutil.rmtree('/tmp/shot', ignore_errors=True)
    os.mkdir('/tmp/shot')
    return '/tmp/shot/p'


stats = {'done_early': 0, 'identical': 0, 'rendered': 0, 'stock_identical': 0, 'pages_checked': 0}


def compare_all(i, a, b, what):
    """The finished document against the wrapped full pass."""
    pa, pb = read(a), read(b)
    if pa is None or pb is None:
        if pa is not pb:
            problems.append('%s %s: only one side made a PDF' % (i, what))
        return
    if pa == pb:
        stats['identical'] += 1
    else:
        stats['rendered'] += 1
        n, m = pages(a), pages(b)
        if n != m:
            problems.append('%s %s: %d pages, expected %d' % (i, what, n, m))
            return
        x, y = render(a, 1, n, shot()), render(b, 1, n, shot())
        bad = [k + 1 for k in range(n) if x[k] != y[k]]
        if bad or len(x) != n:
            problems.append('%s %s: pixels differ on pages %s' % (i, what, bad[:9]))
    stats['pages_checked'] += pages(b)


def compare_state(i):
    a, b = synctex(WORK + '/output.synctex.gz'), synctex(REF + '/output.synctex.gz')
    if a != b:
        problems.append('%s synctex differs' % i)
    for d, _, fs in os.walk(REF):
        for f in fs:
            rel = os.path.relpath(os.path.join(d, f), REF)
            if f.endswith(STATE) and read(os.path.join(REF, rel)) != read(os.path.join(WORK, rel)):
                problems.append('%s %s differs' % (i, rel))

    def log(d):
        s = read(d + '/output.log').decode('latin1')
        # memory statistics and the time stamp are not part of the result
        s = s.split('Here is how much of', 1)[0]
        return re.sub(r'^.*\n', '', s, count=1)
    if log(WORK) != log(REF):
        a, b = log(WORK).split('\n'), log(REF).split('\n')
        at = next((k for k, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
        problems.append('%s log differs: %r, expected %r' % (i, a[at:at + 2], b[at:at + 2]))


def compare_page(i, n):
    page = CTL + '/page.pdf'
    if shutil.which('pdftoppm'):
        ours, ref = (subprocess.run(['pdftoppm', '-r', '20', '-f', str(k), '-l', str(k), f], capture_output=True).stderr
                     for f, k in ((page, 1), (REF + '/output.pdf', n)))
        if ours and not ref:
            problems.append('%s page %d is damaged: %s' % (i, n, ours[:90]))
    if corrupt and i == 1:
        subprocess.run(['qpdf', '--empty', '--pages', REF + '/output.pdf', str(n % pages(REF + '/output.pdf') + 1), '--', '/tmp/bad.pdf'])
        page = '/tmp/bad.pdf'
    a, b = sheet(CTL + '/page.synctex.gz', n), sheet(REF + '/output.synctex.gz', n)
    if a != b or not a:
        problems.append('%s page %d: synctex differs' % (i, n))
    if text(page, 1) != text(REF + '/output.pdf', n):
        problems.append('%s page %d: text differs' % (i, n))
    x = render(page, 1, 1, shot())
    y = render(REF + '/output.pdf', n, n, shot())
    if len(x) != 1 or x != y:
        problems.append('%s page %d: pixels differ' % (i, n))


def sheet(p, n):
    """The SyncTeX records of one page."""
    m = re.search(rb'^\{%d$.*?^\}%d$' % (n, n), synctex(p) or b'', re.S | re.M)
    return m and m.group()


def rewrite_all(new_inode):
    """Writes every source again without a change, as a full sync does."""
    for d, _, fs in os.walk(WORK):
        for f in fs:
            if f.endswith(('.tex', '.sty', '.png', '.bib', '.jpg', '.eps', '.otf')):
                p = os.path.join(d, f)
                b = read(p)
                open(p + ('~' if new_inode else ''), 'wb').write(b)
                if new_inode:
                    os.rename(p + '~', p)


def find_page(name, line, rnd, total):
    """Page of an edited line, from the reference pass."""
    r = subprocess.run(['synctex', 'view', '-i', '%d:0:%s' % (line, os.path.join(REF, os.path.dirname(main), '.', name)),
                        '-o', REF + '/output.pdf'], capture_output=True, text=True, cwd=REF)
    m = re.search(r'^Page:(\d+)', r.stdout, re.M)
    return min(int(m.group(1)), total) if m else rnd.randrange(1, total + 1)


steps = {'next': [], 'next2': [], 'forward': [], 'back': [], 'last': []}


def walk(f, rnd, i, at, n):
    """More pages without a new edit, as when the reader scrolls."""
    made = {at}
    for step in steps:
        if step.startswith('next'):
            want = at + int(step[4:] or 1)
        elif step == 'forward':
            want = rnd.randrange(at + 3, n + 1) if at + 3 <= n else n + 1
        elif step == 'last':  # often made while \enddocument is at work
            want = n
        else:
            left = [k for k in range(1, max(made)) if k not in made]
            want = rnd.choice(left) if left else n + 1
        if want > n or want in made:
            continue
        r, dt = f.ask('page', want)
        if r[0] != 'page' or r[1] != str(want):
            problems.append('%d %s page %d: answer %s' % (i, step, want, r))
            return r
        made.add(want)
        steps[step].append(dt)
        compare_page('%d %s' % (i, step), want)


def outputs(d):
    return {f: read(d + '/' + f) for f in os.listdir(d) if f.startswith('output.')}


def needs_rerun():
    """Did the reference pass change a file that TeX reads next time?"""
    for d, _, fs in os.walk(REF):
        for f in fs:
            p = os.path.join(d, f)
            if not f.endswith(('.pdf', '.xdv', '.log', '.fls', '.gz')) and read(p) != read(
                    os.path.join(WORK, os.path.relpath(p, REF))):
                return True
    return False


def ms(v):
    return '%.0f' % (1000 * v)


def main_run():
    global main
    rnd = random.Random(seed)
    sync('/tmp/empty', WORK)
    if doc.startswith('fixture:'):
        src = '/fixtures/' + doc[8:]
        copy_into(src, WORK)
        for f in os.listdir(WORK):
            if f.startswith('output.') or f == 'options.json':
                os.unlink(WORK + '/' + f)
        files = [main]
    else:
        files = gen.make(doc, WORK, seed, engine, full=bool(subprocess.run(
            ['kpsewhich', 'beamer.cls'], capture_output=True).stdout))
    sync(WORK, REF)
    f = CompilerInit()  # at once: the supervisor does not wait for ever
    if engine == 'lualatex':  # the first run ever builds a font database and logs that
        subprocess.run(latexmk(False), cwd=REF, capture_output=True)
        sync(WORK, REF)
    t = time.time()
    stock = subprocess.run(latexmk(False), cwd=REF, capture_output=True, env=dict(os.environ, COMPILER_INIT_SOCK=''))
    stock_full = time.time() - t
    if engine == 'lualatex':
        f.ask('full', *latexmk(True))
        for x in os.listdir(WORK):
            if x.startswith('output.'):
                os.unlink(os.path.join(WORK, x))
    r, full_time = f.ask('full', *latexmk(True))
    st = f.ask('status')[0]
    print('%s %s: stock exit %d, supervised %s, status %s' % (doc, engine, stock.returncode, r, st), flush=True)
    if r != ['exit', str(stock.returncode)]:
        problems.append('first run: exit code %s, stock %d' % (r, stock.returncode))
    if read(REF + '/output.pdf') is None:
        print(json.dumps({'doc': doc, 'na': 'stock engine makes no PDF'}))
        return
    compare_all('first', WORK + '/output.pdf', REF + '/output.pdf', 'full run')
    fls = [set(l for l in read(d + '/output.fls').decode().split('\n')) for d in (WORK, REF)]
    if fls[0] != fls[1]:
        problems.append('first run: .fls differs: %s' % sorted(fls[0] ^ fls[1])[:4])
    if read(WORK + '/output.synctex.gz') and synctex(WORK + '/output.synctex.gz') != synctex(REF + '/output.synctex.gz'):
        problems.append('first run: synctex differs from stock')
    extra = set(os.listdir(WORK)) ^ set(os.listdir(REF))
    if extra:
        notes.append('files only on one side: %s' % sorted(extra))
    total = pages(REF + '/output.pdf')
    result = {'doc': doc, 'engine': engine, 'pages': total, 'full': full_time, 'stock_full': stock_full, 'pss_full': st[3], 'saved_full': st[2],
              'eligible': st[4]}
    if st[4] != 'ok':
        print(json.dumps(dict(result, problems=problems, notes=notes)))
        return
    ts, tw, tp, tf, near, scrolled, normal, reruns = [], [], [], [], [], [], [], 0
    pss = [int(st[3])]
    n_page = 0
    save_state()
    for i in range(1, count + 1):
        inv = i % 12 == 0
        if inv and rnd.random() < .5 and not doc.startswith('fixture:'):
            gen.edit(rnd, WORK, files, i)  # an invalidating edit with another one
        if doc.startswith('fixture:'):
            what = fixture_edit(rnd, i)
        else:
            what = gen.edit(rnd, WORK, files, i, invalidating=inv)
        if i % 4:  # edits themselves are written in place
            rewrite_all(new_inode=i % 4 == 2)
        # reference: full passes from the same state as the supervised run
        sync(WORK, REF)
        a, code_w = full_pass(True)
        n = pages(REF + '/output.pdf') if read(REF + '/output.pdf') else 0
        if not n:
            sync(WORK, REF)
            full_pass(False)
            if read(REF + '/output.pdf'):
                problems.append('%d %s: only the stock engine makes a PDF' % (i, what[0]))
            errors = re.findall(rb'^! .*', read(REF + '/output.log') or b'', re.M)[-2:]
            notes.append('%d %s: the stock engine makes no PDF: %r' % (i, what[0], errors))
            f.ask('full', *latexmk(True))
            continue
        tw.append(a)
        keep = '/tmp/wrapped.pdf'
        want = find_page(what[1], what[2], rnd, n) if what[1] else rnd.randrange(1, n + 1)
        before, early = outputs(WORK), []
        for k in range(1 if i % 7 == 0 else 12 if race else 0):
            # A run that is overtaken by an edit, often before it has begun. The
            # run sees other text first: a late copy of it must not be used.
            p = os.path.join(WORK, what[1]) if race and what[1] else None
            if p:
                now = read(p)
                open(p, 'wb').write(now.replace(b' time ', b' xxxx '))
            f.send(*(('page', rnd.randrange(1, n + 1)) if k % 3 else ('finish',)))
            time.sleep(rnd.random() * (.004 if race else .3))
            f.send('cancel')
            while (got := f.read()) != ['ok']:
                early.append(got)
            if p:
                open(p, 'wb').write(now)
        early = [a for a in early if a[0] == 'done']
        if early:  # it was done before the cancel: that is the state to go on from
            stats['done_early'] += 1
            sync(WORK, REF)
            full_pass(True)
            n = pages(REF + '/output.pdf')
            want = min(want, n)
            save_state()
        elif outputs(WORK) != before:
            problems.append('%d a cancelled run changed the project' % i)
        owed = any(a[1] == '1' for a in early)
        r, dt = f.ask('page', want)
        if r[0] == 'normal':
            normal.append('%d %s: %s' % (i, what[0], r[1]))
        elif r[0] == 'page':
            tp.append(dt)
            n_page += 1
            compare_page(i, want)
        if r[0] == 'page' and i % 3 == 1:
            r = walk(f, random.Random(seed * 1000 + i), i, want, n) or r
        if r[0] == 'page' and (i % 3 != 1 or i % 2 == 0):
            # a second edit at the same place while only the page is up to date
            if what[1] and what[0] != 'image':
                p = os.path.join(WORK, what[1])
                s = open(p).read().split('\n')
                k = next((k for k in range(what[2] - 1, len(s)) if s[k][:1].isupper() and len(s[k].split(' ')) > 6
                          and '\\' not in s[k].split(' ')[4]), None)
                if k is not None:
                    w = s[k].split(' ')
                    w[4] = 'again%d' % i
                    s[k] = ' '.join(w)
                    open(p, 'w').write('\n'.join(s))
                    sync(WORK, REF)
                    full_pass(True)
                    n = pages(REF + '/output.pdf')
                    want = find_page(what[1], k + 1, random.Random(i), n)
                    r, dt = f.ask('page', want)
                    if r[0] == 'page':
                        (scrolled if i % 3 == 1 else near).append(dt)
                        n_page += 1
                        compare_page(i, want)
                    else:
                        normal.append('%d again: %s' % (i, r[1:]))
        if r[0] == 'page':
            owed = owed or needs_rerun()
            r, dt = f.ask('finish')
            if r[0] == 'done' and r[1] != str(int(owed)):
                problems.append('%d rerun flag is %s, expected %d' % (i, r[1], owed))
        if r[0] == 'done':
            tf.append(dt)
            if corrupt and i == 2:
                s = open(WORK + '/main.tex').read().replace('time', 'tyme', 40)
                open(REF + '/main.tex', 'w').write(s)
                full_pass(True)
            compare_all(i, WORK + '/output.pdf', REF + '/output.pdf', what[0])
            compare_state(i)
            shutil.copyfile(REF + '/output.pdf', keep)
        f_status = f.ask('status')[0]
        pss.append(int(f_status[3]))
        if r[0] == 'done':
            stock_pass(i, what, keep, ts)
        if r[0] == 'normal' or (r[0] == 'done' and r[1] == '1'):
            reruns += r[0] == 'done'
            r, _ = f.ask('full', *latexmk(True))
            if r[0] != 'exit':
                problems.append('%d: full run answered %s' % (i, r))
        save_state()
    f.ask('drop')
    st = f.ask('status')[0]
    if st[2] not in ('0', '-'):
        problems.append('drop left %s' % st[2])
    med = lambda v: ms(statistics.median(v)) if v else '-'
    result.update(edits=count, page_checks=n_page, page_ms=med(tp), page_worst=ms(max(tp)) if tp else '-',
                  near_ms=med(near), near_worst=ms(max(near)) if near else '-', finish_ms=med(tf),
                  stock_ms=med(ts), wrapped_ms=med(tw), pss_max=max(pss), normal=normal, reruns=reruns,
                  finished=len(tf), steps={k: [len(v), med(v), ms(max(v)) if v else '-'] for k, v in {**steps, 'edit after': scrolled}.items()}, problems=problems, notes=notes, **stats)
    print(json.dumps(result))


def save_state():
    """What the engine will find next time, for the stock pass."""
    shutil.rmtree('/tmp/state', ignore_errors=True)
    copy_into(WORK, '/tmp/state')


def stock_pass(i, what, wrapped, ts):
    """Same sources and same earlier output, but without the wrapper."""
    sync('/tmp/state', REF)
    for d, _, fs in os.walk(WORK):
        for x in fs:
            rel = os.path.relpath(os.path.join(d, x), WORK)
            if rel.endswith(('.tex', '.png', '.sty', '.cls', '.eps', '.jpg', '.bib')):
                shutil.copyfile(os.path.join(WORK, rel), os.path.join(REF, rel))
    if what[0] == 'bbl':
        return
    t, _ = full_pass(False)
    ts.append(t)
    a, b = read(REF + '/output.pdf'), read(wrapped)
    if a == b:
        stats['stock_identical'] += 1
    elif text(REF + '/output.pdf') != text(wrapped):
        problems.append('%s %s: text differs from the stock engine' % (i, what[0]))


def fixture_edit(rnd, i):
    p = WORK + '/' + main
    s = open(p, encoding='utf8').read()
    end = s.index(r'\end{document}')
    s = s[:end] + '\nEdit number %d of this text.\n\n' % i + s[end:]
    open(p, 'w', encoding='utf8').write(s)
    return 'word', main, s[:end].count('\n') + 2


if __name__ == '__main__':
    if doc.startswith('fixture:'):
        src = '/fixtures/' + doc[8:] + '/'
        main = next(f for f in ('main.tex', 'main.Rtex', 'subdirectory/main.tex') if os.path.exists(src + f))
    os.makedirs('/tmp/empty', exist_ok=True)
    main_run()
    sys.exit(1 if problems else 0)
