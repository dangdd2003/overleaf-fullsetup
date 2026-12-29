import { Facet, StateEffect, StateField } from '@codemirror/state'

/** The name of the open document, for extensions that only have the state. */
export const openDocName = Facet.define<string, string | undefined>({
  combine: values => values[0],
})

export const docName = (docName: string) =>
  StateField.define<string>({
    create() {
      return docName
    },
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setDocNameEffect)) {
          value = effect.value
        }
      }
      return value
    },
    provide: field => openDocName.from(field),
  })

export const setDocNameEffect = StateEffect.define<string>()

export const setDocName = (docName: string) => {
  return {
    effects: setDocNameEffect.of(docName),
  }
}
