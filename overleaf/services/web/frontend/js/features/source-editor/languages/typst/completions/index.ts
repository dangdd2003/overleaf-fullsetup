import { CompletionSource } from '@codemirror/autocomplete'
import {
  codeCompletions,
  mathCompletions,
  pathCompletions,
  rawCompletions,
  referenceCompletions,
} from '../complete'

export const completionSources: CompletionSource[] = [
  referenceCompletions,
  pathCompletions,
  codeCompletions,
  mathCompletions,
  rawCompletions,
]
