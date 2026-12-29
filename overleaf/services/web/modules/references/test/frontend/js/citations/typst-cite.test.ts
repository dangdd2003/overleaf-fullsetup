import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { waitFor } from '@testing-library/react'
import {
  acceptCompletion,
  autocompletion,
  startCompletion,
} from '@codemirror/autocomplete'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { typst } from '@/features/source-editor/languages/typst'
import {
  citeTargetAt,
  insertKeys,
  isInCite,
  typedAt,
} from '../../../../frontend/js/citations/cite-target'
import { citeFromOutside } from '../../../../frontend/js/citations/completion'
import { isLiveSearch } from '../../../../frontend/js/citations/live-search'
import { extension } from '../../../../frontend/js/entry/extension-reference-picker'
import { setProjectEntries } from '../../../../frontend/js/citations/project-entries'
import { clearSearchCaches } from '../../../../frontend/js/citations/search'

// | marks the cursor, or both ends of the selection
function stateOf(text: string) {
  const [before, middle, after] = text.split('|')
  const selected = after === undefined ? '' : middle
  return EditorState.create({
    doc: before + middle + (after ?? ''),
    selection: EditorSelection.range(
      before.length,
      before.length + selected.length
    ),
    extensions: typst(),
  })
}

const isKey = (text: string) => ['alpha', 'beta', 'a+b'].includes(text)

function insert(text: string, ...keys: string[]) {
  const state = stateOf(text)
  const target = citeTargetAt(state, isKey)
  if (!target) return null
  return state.update(insertKeys(state, target, keys)).state.doc.toString()
}

const typedIn = (text: string) => {
  const state = stateOf(text)
  return typedAt(state, state.selection.main.head)?.text
}

describe('Typst citations', function () {
  it('are found where a key is typed', function () {
    expect(typedIn('see @|')).to.equal('')
    expect(typedIn('see @al|')).to.equal('al')
    expect(typedIn('#cite(<al|')).to.equal('al')
    expect(typedIn('#{ cite( <al|> ) }')).to.equal('al')
    expect(typedIn('#cite(label("a+|"))')).to.equal('a+')
  })

  it('are not found outside citations', function () {
    for (const text of [
      'mail a@b|',
      '\\@al|',
      '"text" `@al|`',
      '// @al|',
      '#let x = "@al|"',
      '$ @al| $',
      '@alpha |',
      '#link(<al|>)',
    ]) {
      expect(isInCite(stateOf(text)), text).to.be.false
    }
  })

  it('keeps a key at the cursor and adds the picked ones', function () {
    expect(insert('@alpha|.', 'x', 'y')).to.equal('@alpha @x @y.')
    expect(insert('@|alpha', 'x')).to.equal('@x @alpha')
    expect(insert('@al|pha[p. 3] end', 'x')).to.equal('@alpha[p. 3] @x end')
    expect(insert('#cite(<alpha|>)', 'x')).to.equal('#cite(<alpha>) @x')
    expect(insert('#cite(<|alpha>)', 'x')).to.equal('@x #cite(<alpha>)')
    expect(
      insert('#cite(<al|pha>, supplement: [a (b)]) end', 'x', 'c d')
    ).to.equal('#cite(<alpha>, supplement: [a (b)]) @x #cite(label("c d")) end')
    expect(insert('#{ cite(<alpha|>) }', 'x')).to.equal(
      '#{ cite(<alpha>) + cite(<x>) }'
    )
  })

  it('keeps what follows a key that needs a call', function () {
    expect(insert('@|alpha|[p. 3] b', 'c d')).to.equal(
      '#cite(label("c d"), supplement: [p. 3]) b'
    )
    expect(insert('@|alpha|[p. 3](a)', 'c d', 'x')).to.equal(
      '#cite(label("c d"), supplement: [p. 3]); @x(a)'
    )
    expect(insert('see @al|(x)', 'c d')).to.equal('see #cite(label("c d"));(x)')
    expect(insert('@alpha|(x)', 'c d')).to.equal(
      '@alpha #cite(label("c d"));(x)'
    )
    expect(insert('@al|. End', 'c d')).to.equal('#cite(label("c d")). End')
  })

  it('leaves code that is right when the only key is removed', function () {
    expect(insert('#let z = cite(<|alpha|>)')).to.equal('#let z = none')
    expect(insert('#{ cite(<|alpha|>) + cite(<beta>) }')).to.equal(
      '#{ none + cite(<beta>) }'
    )
    expect(insert('#{ std.cite(<|alpha|>) }')).to.equal('#{ none }')
    expect(insert('#std.cite(<|alpha>)', 'x')).to.equal('@x #std.cite(<alpha>)')
  })

  it('replaces what is half typed or selected', function () {
    expect(insert('@vas| text', 'x', 'y')).to.equal('@x @y text')
    expect(insert('@alpha.|', 'x')).to.be.null
    expect(insert('@|al|pha', 'x')).to.equal('@x')
    expect(insert('@|alpha|[p. 3]', 'x', 'y')).to.equal('@x[p. 3] @y')
    expect(insert('@|alpha|', 'c d')).to.equal('#cite(label("c d"))')
    expect(insert('#cite(<|alpha|>, form: "prose")', 'x')).to.equal(
      '#cite(<x>, form: "prose")'
    )
    expect(insert('#cite(<vas|>)', 'c d')).to.equal('#cite(label("c d"))')
    expect(insert('#cite(label("|a+b|"))', 'x')).to.equal('#cite(<x>)')
    expect(insert('a @|alpha|[p. 3] b')).to.equal('a  b')
    expect(insert('a #cite(<|alpha|>) b')).to.equal('a  b')
  })
})

describe('Typst live search', function () {
  let view: EditorView

  function createView(text: string) {
    const state = stateOf(text)
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: state.doc,
        selection: state.selection,
        extensions: [
          typst(),
          autocompletion({ defaultKeymap: false, interactionDelay: 0 }),
          extension(),
        ],
      }),
    })
    view.focus()
  }

  const press = () =>
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: ' ',
        code: 'Space',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
    )

  const rows = () =>
    [...document.querySelectorAll('.ol-cm-live-search-key')].map(
      row => row.textContent
    )

  async function pick(text: string) {
    createView(text)
    press()
    expect(isLiveSearch(view.state)).to.be.true
    await waitFor(() => expect(rows()).to.have.length(1))
    // the popup of the label and key completion is not there as well
    expect(
      document.querySelectorAll('.cm-tooltip-autocomplete')
    ).to.have.length(1)
    expect(acceptCompletion(view)).to.be.true
    return view.state.doc.toString()
  }

  beforeEach(function () {
    clearSearchCaches()
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: { citeAutocomplete: true, referencePicker: true },
    } as any)
    fetchMock.removeRoutes().clearHistory()
  })

  afterEach(function () {
    view.destroy()
    setProjectEntries([])
    fetchMock.removeRoutes().clearHistory()
  })

  it('writes the key that is picked', async function () {
    for (const [key, text, result] of [
      ['alpha', 'see @al| now', 'see @alpha now'],
      ['alpha', '@al|zz.', '@alpha.'],
      ['alpha', '#cite(<al|', '#cite(<alpha>'],
      ['alpha', '#cite(<al|>)', '#cite(<alpha>)'],
      ['a+b', 'see @a|', 'see #cite(label("a+b"))'],
      ['a+b', '#cite(<a|>)', '#cite(label("a+b"))'],
      ['a+b', '#cite(label("a|"))', '#cite(label("a+b"))'],
    ]) {
      setProjectEntries([{ source: 'project', key, fields: {} }])
      expect(await pick(text), text).to.equal(result)
      view.destroy()
    }
  })

  it('copies an outside entry and takes the key it got', async function () {
    createView('see @vas| now')
    fetchMock.post(/\/references\/add/, {
      path: '/references.bib',
      key: 'lee+b',
      added: false,
    })
    await citeFromOutside({
      source: 'library',
      id: '1',
      key: 'lee',
      fields: {},
    })(view, { label: 'library:1' }, 5, 8)
    expect(view.state.doc.toString()).to.equal('see #cite(label("lee+b")) now')
  })

  for (const [hit, got, text, result] of [
    [
      'lee',
      'lee+b',
      '@vas|[p. 3] a',
      '#cite(label("lee+b"), supplement: [p. 3]) a',
    ],
    ['lee+b', 'lee', '@vas|[p. 3] a', '@lee[p. 3] a'],
  ]) {
    it(`keeps the supplement when ${hit} becomes ${got}`, async function () {
      createView(text)
      fetchMock.post(/\/references\/add/, {
        path: '/references.bib',
        key: got,
        added: false,
      })
      const from = text.indexOf('@') + 1
      await citeFromOutside({
        source: 'library',
        id: '1',
        key: hit,
        fields: {},
      })(view, { label: 'library:1' }, from, text.indexOf('|'))
      expect(view.state.doc.toString()).to.equal(result)
    })
  }

  it('leaves Ctrl-Space to the completion of labels elsewhere', function () {
    createView('text |')
    startCompletion(view)
    press()
    expect(isLiveSearch(view.state)).to.be.false
  })
})
