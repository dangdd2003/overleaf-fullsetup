import getMeta from '@/utils/meta'

/**
 * False when a site admin turned a tool group off for the user. For
 * presentation only: the server checks every call.
 */
export function toolGroupAllowed(group: string) {
  return getMeta('ol-aiToolSwitches')?.[group] !== false
}
