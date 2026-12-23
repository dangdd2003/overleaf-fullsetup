// -1 represents an unlimited compile timeout.
// Keep the upstream 60 second check for every other value.
export function hasShortCompileTimeout(timeout: number | undefined): boolean {
  if (timeout === undefined || timeout === -1) {
    return false
  }
  return timeout <= 60
}
