"""Deterministic test documents and random edits. Needs no TeX packages beyond
a small install, except for the beamer and listing documents."""
import os
import random
import shutil
import struct
import subprocess
import zlib

WORDS = """time people year way day thing man world life hand part child eye
woman place work week case point company number group problem fact measure
theory value signal model system result method sample figure table error rate
surface energy field matter light sound water paper reader chapter section
approximately consequently representation characteristic configuration
the of and to in is that for with as on by this are be from or which""".split()


def png(path, rnd, size=40):
    rows = b''
    for _ in range(size):
        rows += b'\0' + bytes(rnd.randrange(256) for _ in range(size * 3))
    def chunk(kind, data):
        body = kind + data
        return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body))
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n'
                + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


def words(rnd, n):
    s = ' '.join(rnd.choice(WORDS) for _ in range(n))
    return s[0].upper() + s[1:] + '.'


def para(rnd):
    s = ' '.join(words(rnd, rnd.randrange(6, 18)) for _ in range(rnd.randrange(3, 8)))
    if rnd.random() < .15:
        s += r'\footnote{' + words(rnd, 9) + '}'
    if rnd.random() < .15:
        s += r' We have $x_{%d}=\sqrt{%d+y^2}$ here.' % (rnd.randrange(9), rnd.randrange(99))
    if rnd.random() < .1:
        s += r' \mymac{} again.'
    return s


def block(rnd, i, key):
    """One paragraph-sized piece of the body, always a single line per item."""
    k = rnd.random()
    if k < .05:
        return ['\\begin{figure}[htbp]\\centering',
                '\\includegraphics[width=%dmm]{img%d.png}' % (rnd.randrange(20, 60), rnd.randrange(3)),
                '\\caption{%s}\\label{fig:%s%d}' % (words(rnd, 6), key, i), '\\end{figure}']
    if k < .09:
        return ['\\begin{table}[tb]\\centering', '\\begin{tabular}{lrr}',
                r'a & b & c \\ \hline'] + [
                r'%s & %d & %d \\' % (rnd.choice(WORDS), rnd.randrange(99), rnd.randrange(999))
                for _ in range(rnd.randrange(3, 8))] + [
                '\\end{tabular}', '\\caption{%s}\\label{tab:%s%d}' % (words(rnd, 5), key, i),
                '\\end{table}']
    if k < .13:
        return ['\\begin{equation}\\label{eq:%s%d}' % (key, i),
                '\\sum_{i=1}^{%d} a_i = \\int_0^1 f(x)\\,dx' % rnd.randrange(99), '\\end{equation}']
    if k < .16:
        return ['\\begin{itemize}'] + ['\\item ' + words(rnd, 12) for _ in range(4)] + ['\\end{itemize}']
    if k < .18:
        return ['\\begin{verbatim}'] + ['%s {%s} \\%s %%' % tuple(rnd.choice(WORDS) for _ in range(3))
                                         for _ in range(rnd.randrange(3, 30))] + ['\\end{verbatim}']
    if k < .22:
        return [r'\section{%s}\label{sec:%s%d}' % (words(rnd, 4)[:-1], key, i)]
    if k < .28:
        return [para(rnd) + r' See \ref{sec:%s%d} and page~\pageref{sec:%s%d}, \cite{ref%d}.'
                % (key, max(0, i - rnd.randrange(30)), key, 0, rnd.randrange(8))]
    if k < .285:
        return [r'\renewcommand{\mymac}{the %s macro}' % rnd.choice(WORDS)]
    return [para(rnd)]


def body(rnd, blocks, key):
    out = [r'\section{%s}\label{sec:%s0}' % (words(rnd, 3)[:-1], key), '']
    for i in range(1, blocks):
        out += block(rnd, i, key) + ['']
    return out


def write(d, name, lines):
    with open(os.path.join(d, name), 'w') as f:
        f.write('\n'.join(lines) + '\n')


def bib():
    return ['@article{ref%d,author={A. Author%d},title={Title %d},journal={J},year={%d}}'
            % (i, i, i, 1990 + i) for i in range(8)]


def preamble(cls, extra=(), fonts=()):
    return [cls, r'\usepackage{graphicx,amsmath}'] + list(fonts) + list(extra) + [
        r'\usepackage{mystyle}', r'\usepackage{hyperref}', r'\newcommand{\mymac}{the first macro}']


def drawing(rnd, i):
    """Uses PDF objects that pgf only finishes at the end of the document."""
    return (r'\begin{tikzpicture}\draw[->] (0,0) -- (%d,2) node {%s};\shade[ball color=red] (1,1) circle (.5);'
            r'\fill[blue,opacity=.%d] (0,0) rectangle (2,1);\fill[green,opacity=.%d] (1,.5) rectangle (3,2);'
            r'\fill[pattern=north east lines] (4,0) rectangle (5,1);'
            r'\shade[left color=blue,right color=white,transform canvas={rotate=%d}] (3,1) rectangle (4,2);\end{tikzpicture}'
            % (rnd.randrange(1, 6), rnd.choice(WORDS), rnd.randrange(2, 9), rnd.randrange(2, 9), i))


def make(kind, d, seed, engine='pdflatex', full=False):
    """Writes a document. Returns the names of the files that hold body text."""
    rnd = random.Random(seed)
    write(d, 'mystyle.sty', [r'\ProvidesPackage{mystyle}', r'\setlength{\parindent}{12pt}'])
    write(d, 'refs.bib', bib())
    for i in range(3):
        png(os.path.join(d, 'img%d.png' % i), rnd)
    fonts = []
    if engine == 'pdflatex':
        fonts = [r'\usepackage[T1]{fontenc}', r'\usepackage{lmodern}']
        if full:
            fonts.append(r'\usepackage{microtype}')
    elif full:
        fonts = [r'\usepackage{fontspec}']
    if kind == 'localfont':  # a font file in the project, which the engine may map
        src = subprocess.run(['kpsewhich', 'lmroman10-regular.otf'], capture_output=True, text=True).stdout.strip()
        shutil.copyfile(src, os.path.join(d, 'own.otf'))
        fonts = [r'\usepackage{fontspec}', r'\setmainfont{own.otf}[Path=./]']
        kind = 'paper'
    end = [r'\bibliographystyle{plain}', r'\bibliography{refs}', r'\end{document}']
    if kind == 'paper':
        write(d, 'main.tex', preamble(r'\documentclass[twocolumn]{article}', fonts=fonts)
              + [r'\title{A paper}\author{Nobody}', r'\begin{document}', r'\maketitle', '']
              + body(rnd, 95, 'p') + end)
        return ['main.tex']
    if kind in ('thesis', 'book'):
        chapters, blocks = (10, 104) if kind == 'thesis' else (24, 138)
        cmd = r'\include' if kind == 'thesis' else r'\input'
        names = []
        for c in range(chapters):
            names.append('ch%d.tex' % c)
            write(d, names[-1], [r'\chapter{%s}\label{ch:%d}' % (words(rnd, 3)[:-1], c), '']
                  + body(rnd, blocks, 'c%d-' % c))
        write(d, 'main.tex', preamble(r'\documentclass[11pt]{%s}' % ('report' if kind == 'thesis' else 'book'), fonts=fonts)
              + [r'\begin{document}', r'\tableofcontents', r'\listoffigures']
              + [cmd + '{ch%d}' % c for c in range(chapters)] + end)
        return names
    if kind == 'beamer':
        out = [r'\documentclass{beamer}', r'\usetheme{Madrid}', r'\usepackage{mystyle,tikz}', r'\usetikzlibrary{patterns}',
               r'\newcommand{\mymac}{the first macro}', r'\title{Talk}\author{Nobody}',
               r'\begin{document}', r'\begin{frame}\titlepage\end{frame}',
               r'\begin{frame}\tableofcontents\end{frame}']
        for i in range(45):
            if i % 6 == 0:
                out.append(r'\section{%s}' % words(rnd, 3)[:-1])
            if i % 7 == 3:
                out += [r'\begin{frame}[fragile]{Code %d}' % i, words(rnd, 12), r'\begin{verbatim}'] + [
                        'x = {%s} %%' % words(rnd, 3) for _ in range(5)] + [r'\end{verbatim}', r'\end{frame}']
            elif i % 7 == 5:
                out += [r'\begin{frame}{Drawing %d}' % i, words(rnd, 10),
                        drawing(rnd, i), r'\end{frame}']
            else:
                out += [r'\begin{frame}{Frame %d}' % i, words(rnd, 12), r'\begin{itemize}'] + [
                        r'\item<%d-> ' % (j + 1) + words(rnd, 7) for j in range(3)] + [
                        r'\end{itemize}', r'\includegraphics[width=1cm]{img%d.png}' % (i % 3), r'\end{frame}']
        write(d, 'main.tex', out + [r'\end{document}'])
        return ['main.tex']
    if kind == 'listing':  # files written and read again in one run
        out = preamble(r'\documentclass{article}', fonts=fonts,
                       extra=[r'\usepackage[skins,listings]{tcolorbox}'])
        out += [r'\begin{document}'] + body(rnd, 40, 'l')
        for i in range(30):
            out += [r'\begin{tcblisting}{title=Box %d}' % i, words(rnd, 6),
                    r'\textbf{%s}' % words(rnd, 3), r'\end{tcblisting}', '', para(rnd), '']
        write(d, 'main.tex', out + end)
        return ['main.tex']
    if kind in ('packages', 'errors'):
        out = preamble(r'\documentclass[11pt]{article}', fonts=fonts, extra=[
            r'\usepackage{longtable,multicol,booktabs,siunitx,wrapfig,todonotes,listings,pdflscape,makeidx,enumitem}',
            r'\usepackage[backend=bibtex]{biblatex}', r'\addbibresource{refs.bib}', r'\makeindex',
            r'\usepackage[breakable,skins]{tcolorbox}', r'\usepackage{pdfpages,transparent,lastpage,fancyhdr,lineno}',
            r'\usepackage{algorithm,algorithmic}', r'\pagestyle{fancy}\cfoot{\thepage\ of \pageref{LastPage}}'])
        out.insert(len(out) - 1, r'\usepackage{cleveref}')
        out += [r'\begin{document}', r'\tableofcontents', r'\listoftodos']
        for c in range(6):
            out += body(rnd, 14, 'k%d-' % c)
            out += [r'\begin{longtable}{lS}\caption{Long %d}\\\toprule a & {b}\\\midrule\endhead' % c] + [
                r'%s\index{%s} & %d.%d\\' % (rnd.choice(WORDS), rnd.choice(WORDS), i, i) for i in range(70)] + [
                r'\bottomrule\end{longtable}', '']
            out += [r'\begin{multicols}{2}'] + [x for _ in range(9) for x in (para(rnd), '')] + [r'\end{multicols}', '']
            out += [r'\begin{tcolorbox}[breakable,title=Box]'] + [x for _ in range(7) for x in (para(rnd), '')] + [r'\end{tcolorbox}', '']
            out += [r'\todo{%s}' % words(rnd, 5) + para(rnd), '', r'{\transparent{0.4}\includegraphics[width=3cm]{img1.png}}', '']
            out += [r'\begin{landscape}', para(rnd), r'\end{landscape}', r'\cref{sec:k%d-0}, \num{%d}' % (c, c * 12345), '']
            out += [r'\begin{lstlisting}'] + ['for (i = %d) { %s }' % (i, rnd.choice(WORDS)) for i in range(45)] + [r'\end{lstlisting}', '']
            if kind == 'errors':
                out += [r'Broken \undefinedthing{} here $x_1$ and \begin{nosuchenv} text.', '', r"A stray $$ y = \\badthing $$ here.", ""]
        write(d, 'main.tex', out + [r'\printindex', r'\printbibliography', r'\end{document}'])
        return ['main.tex']
    raise ValueError(kind)


OPS = ['word', 'word', 'word', 'delete', 'para', 'macro', 'width', 'figure',
       'table', 'footnote', 'label', 'image']


def edit(rnd, d, files, n, invalidating=False):
    """Changes the project. Returns (what, file, line) of the edited place."""
    if invalidating:
        op = rnd.choice(['preamble', 'sty', 'bbl', 'bib'])
        name = {'preamble': 'main.tex', 'sty': 'mystyle.sty', 'bbl': 'output.bbl', 'bib': 'refs.bib'}[op]
        path = os.path.join(d, name)
        if os.path.exists(path):
            s = open(path).read()
            if op == 'preamble':
                s = s.replace('{the first macro}', '{the first macro %d}' % n, 1)
            elif op == 'sty':
                s = s.replace('12pt', '%dpt' % (13 + n % 5), 1) if '12pt' in s else s + '% ' + str(n) + '\n'
            else:
                s = s.replace('Title', 'Titles', 1)
            open(path, 'w').write(s)
        return op, None, 0
    op = rnd.choice(OPS)
    name = rnd.choice(files)
    path = os.path.join(d, name)
    lines = open(path).read().split('\n')
    start = lines.index(r'\begin{document}') + 1 if r'\begin{document}' in lines else 0
    verb = False
    text = []  # plain paragraph lines
    for i, l in enumerate(lines):
        if '{verbatim}' in l or '{tcblisting}' in l:
            verb = l.startswith(r'\begin')
        if i > start and not verb and l[:1].isupper() and l.endswith(('.', '}')):
            text.append(i)
    at = rnd.choice(text)
    top = not files == ['main.tex'] or 'beamer' not in ''.join(lines[:1])
    if op == 'image':
        i = rnd.randrange(3)
        png(os.path.join(d, 'img%d.png' % i), rnd, rnd.randrange(20, 50))
        hits = [j for j, l in enumerate(lines) if 'img%d.png' % i in l]
        return op, name, (hits[0] if hits else at) + 1
    if op == 'width':
        hits = [j for j, l in enumerate(lines) if '\\includegraphics' in l]
        if hits:
            at = rnd.choice(hits)
            pre, rest = lines[at].split('width=', 1)
            lines[at] = pre + 'width=%d' % rnd.randrange(12, 60) + 'mm' + rest[rest.index(']'):]
    elif op == 'delete':
        w = lines[at].split(' ')
        if len(w) > 8:
            del w[3]
        lines[at] = ' '.join(w)
    elif op == 'para' and top:
        lines[at:at] = [words(rnd, 60), '']
    elif op == 'macro' and top:
        lines[at:at] = [r'\renewcommand{\mymac}{the changed%d macro}\mymac{} is used' % n]
    elif op == 'figure' and top:
        lines[at:at] = [r'\begin{figure}[htbp]\centering\includegraphics[width=33mm]{img1.png}\caption{New %d}\end{figure}' % n, '']
    elif op == 'table' and top:
        lines[at:at] = [r'\begin{table}[htbp]\centering\begin{tabular}{ll}x&%d\\y&z\end{tabular}\caption{T}\end{table}' % n, '']
    elif op == 'footnote':
        w = lines[at].split(' ')
        w[min(2, len(w) - 1)] += r'\footnote{Note %d %s}' % (n, words(rnd, 12))
        lines[at] = ' '.join(w)
    elif op == 'label' and top:
        lines[at:at] = [r'\section{New %d}\label{new:%d}' % (n, n), r'See \ref{new:%d}.' % n, '']
    else:
        op = 'word'
        w = lines[at].split(' ')
        w[min(2, len(w) - 1)] = 'edit%d' % n
        lines[at] = ' '.join(w)
    open(path, 'w').write('\n'.join(lines))
    return op, name, at + 1
