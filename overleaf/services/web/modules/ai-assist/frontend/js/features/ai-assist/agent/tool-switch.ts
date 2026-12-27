import getMeta from '@/utils/meta'

/** A site admin's switch for a tool group, or undefined when it is not set. */
export function toolSwitch(group: string): boolean | undefined {
  return getMeta('ol-aiToolSwitches')?.[group]
}

/**
 * False when a site admin turned a tool group off for the user. For
 * presentation only: the server checks every call.
 */
export function toolGroupAllowed(group: string) {
  return toolSwitch(group) !== false
}
