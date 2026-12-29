import { StateEffect } from '@codemirror/state'

/** A language has read what can be folded again, without a change of the text. */
export const foldsRead = StateEffect.define<null>()
