import { findSyntaxErrors, TypstSyntaxError } from './parser'

self.addEventListener('message', event => {
  let errors: TypstSyntaxError[] = []
  try {
    errors = findSyntaxErrors(event.data.text)
  } catch (err) {
    console.error('error in linting', err)
  }
  self.postMessage({ errors })
})
