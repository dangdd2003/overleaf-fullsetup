"""Prints the results of suite.sh as a table."""
import json
import sys
cols = ['pages', 'edits', 'finished', 'page_checks', 'pages_checked', 'identical', 'rendered', 'stock_identical',
        'reruns', 'done_early', 'stock_ms', 'wrapped_ms', 'page_ms', 'page_worst', 'near_ms', 'near_worst', 'finish_ms', 'pss_full', 'pss_max']
print('\t'.join(['image', 'document', 'engine', 'seed', 'mode', 'rc', 'problems', 'normal'] + cols))
for f in [a for a in sys.argv[1:] if a != '-v']:
    for l in open(f):
        j = json.loads(l)
        r = j['r'] or {}
        _, doc, eng, _, seed, *mode = j['job'].split(' ')
        print('\t'.join(map(str, [j['image'], doc, eng, seed, ' '.join(mode), j['rc'], len(r.get('problems', [])) if r else '?',
                                  len(r.get('normal', []))] + [r.get(c, '') for c in cols])))
        if r.get('steps'):
            print('    steps (count, median, worst ms)', r['steps'])
        for p in r.get('problems', [])[:4]:
            print('    PROBLEM', p)
        if not r or j['rc'] and not r.get('problems'):
            print('    OUTPUT', j['out'][:300])
        if r.get('eligible', 'ok') != 'ok' or r.get('na'):
            print('    NOT ELIGIBLE' if 'na' not in r else '    N/A', r.get('eligible') or r['na'])
        for p in r.get('normal', []) if '-v' in sys.argv else []:
            print('    normal', p)
        for p in r.get('notes', [])[:3]:
            print('    note', p)
