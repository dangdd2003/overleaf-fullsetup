"""Compiles a document with each engine through compiler-init, as the app does,
and then makes one edited page (compiler-init/README.md). With the argument `full`
only the first, for the years before 2022, in which the app has no pages. PhiTeX
compiles a document twice, with an edit in between."""
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time

WITH_PAGES = 'full' not in sys.argv[1:]
DOCUMENT = r'''\documentclass{article}
\begin{document}
First\newpage Second\newpage %s
\end{document}
'''


def test(engine, option, work):
    control, project = os.path.join(work, 'control'), os.path.join(work, 'project')
    os.mkdir(control)
    os.mkdir(project)

    def write(text):
        with open(os.path.join(project, 'main.tex'), 'w') as f:
            f.write(DOCUMENT % text)

    write('Third')
    server = subprocess.Popen(['/compiler-init/compiler-init', 'serve', control, project], cwd=project)
    try:
        client = socket.socket(socket.AF_UNIX)
        client.settimeout(120)
        for attempt in range(100):
            try:
                client.connect(os.path.join(control, 'sock'))
                break
            except OSError:
                time.sleep(0.1)
        answers = client.makefile()

        def ask(*command):
            client.sendall(('\t'.join(command) + '\n').encode())
            return answers.readline().rstrip('\n').split('\t')

        assert answers.readline() == 'compiler-init\t1\n'
        if engine == 'phitex':
            return test_phitex(ask, write, project)
        options = '-no-pdf %O' if engine == 'xelatex' else '%O'
        save_pages = ['-e', '$%s = q{/compiler-init/compiler-init engine %s %s %%S}' % (engine, engine, options)]
        answer = ask('full', 'env', 'A=b', 'latexmk', '-jobname=output', '-synctex=1',
                     '-interaction=batchmode', option,
                     *(save_pages if WITH_PAGES else []), 'main.tex')
        assert answer == ['exit', '0'], answer
        assert os.path.exists(os.path.join(project, 'output.pdf'))
        if not WITH_PAGES:
            return
        assert ask('cancel') == ['ok']
        write('Edited')
        answer = ask('page', '3')
        assert answer[:2] == ['page', '3'], answer
        page = os.path.join(control, 'page.pdf')
        text = subprocess.check_output(['qpdf', '--check', page]).decode()
        assert 'No syntax' in text, text
        if shutil.which('pdftotext'):
            text = subprocess.check_output(['pdftotext', page, '-']).decode()
            assert 'Edited' in text, text
        assert ask('free') == ['ok']
        assert ask('page', '3')[0] == 'normal'
    finally:
        server.kill()
        server.wait()


def test_phitex(ask, write, project):
    def compile(word):
        answer = ask('keep', 'env', 'PHITEX_KEEP=/tmp/compiler-init/keep', '/opt/phitex/compile.sh',
                     'latexmk', '-jobname=output', '-outdir=' + project,
                     os.path.join(project, 'main.tex'))
        assert answer == ['exit', '0'], answer
        for name in 'output.pdf', 'output.log', 'output.synctex.gz':
            assert os.path.getsize(os.path.join(project, name)), name
        # and not latexmk, which makes this file
        assert not os.path.exists(os.path.join(project, 'output.fls'))
        if shutil.which('pdftotext'):
            text = subprocess.check_output(['pdftotext', os.path.join(project, 'output.pdf'), '-']).decode()
            assert word in text, text
        with open('/tmp/compiler-init/keep/pid') as f:
            return f.read()

    def memory():
        return int(ask('status')[3])

    engine = compile('Third')
    assert memory() > 0
    assert ask('cancel') == ['ok']
    write('Edited')
    start = time.time()
    assert compile('Edited') == engine, 'the engine did not stay'
    print('PhiTeX: an edit in %d ms' % ((time.time() - start) * 1000))
    assert ask('free') == ['ok']
    assert memory() == 0


failed = False
for engine, option in (('pdflatex', '-pdf'), ('xelatex', '-xelatex'), ('lualatex', '-lualatex'), ('phitex', None)):
    with tempfile.TemporaryDirectory() as work:
        try:
            test(engine, option, work)
            print('ok: compiler-init', engine)
        except Exception as err:
            print('FAILED: compiler-init', engine, repr(err))
            failed = True
shutil.rmtree('/tmp/compiler-init', ignore_errors=True)
sys.exit(failed)
