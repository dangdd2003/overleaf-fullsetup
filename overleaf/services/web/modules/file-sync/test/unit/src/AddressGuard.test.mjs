import { describe, it, expect } from 'vitest'
import {
  canonicalAddress,
  isAddressAllowed,
  internalHostnames,
  isAcceptableHostname,
  vetHostname,
  resolveVettedAddresses,
  parseOutboundUrl,
  normalizeServerUrl,
  isWithinBase,
  curloptResolveEntries,
  GuardedHttpError,
} from '../../../app/src/AddressGuard.mjs'

const PUBLIC = '93.184.216.34'

function codeOf(fn) {
  try {
    fn()
  } catch (err) {
    return err.code
  }
  return null
}

async function codeOfAsync(promise) {
  try {
    await promise
  } catch (err) {
    return err.code
  }
  return null
}

describe('isAddressAllowed', () => {
  it('allows public unicast addresses', () => {
    expect(isAddressAllowed(PUBLIC)).toBe(true)
    expect(isAddressAllowed('2606:2800:220:1::248')).toBe(true)
  })

  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.9',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.100.100.200',
    '0.0.0.0',
    '224.0.0.1',
    '203.0.113.5',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd00:ec2::254',
    'ff02::1',
    '2001:db8::1',
    '100::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:1',
    '::ffff:0:1.2.3.4',
    '64:ff9b::808:808',
    '64:ff9b:1::1',
    '2002:0a00:0001::1',
    '2001:0::1',
  ])('refuses %s', address => {
    expect(isAddressAllowed(address)).toBe(false)
  })

  it('refuses zone-scoped and non-IP text', () => {
    expect(isAddressAllowed('fe80::1%eth0')).toBe(false)
    expect(isAddressAllowed('example.com')).toBe(false)
    expect(isAddressAllowed('')).toBe(false)
  })

  it('refuses this host own interface and internal service addresses', () => {
    expect(isAddressAllowed(PUBLIC, { ownAddresses: new Set([PUBLIC]) })).toBe(
      false
    )
    expect(
      isAddressAllowed(PUBLIC, { internalAddresses: new Set([PUBLIC]) })
    ).toBe(false)
  })

  it('canonicalises IPv6 spellings before checking', () => {
    expect(canonicalAddress('0:0:0:0:0:ffff:7F00:0001')).toBe('127.0.0.1')
    expect(canonicalAddress('[2606:2800:220:1::248]')).toBe(
      '2606:2800:220:1::248'
    )
  })
})

describe('isAcceptableHostname', () => {
  it.each([
    'localhost',
    'a.localhost',
    'printer.local',
    'svc.internal',
    'files',
    'files.example.org.',
    '',
  ])('refuses %s', host => {
    expect(isAcceptableHostname(host)).toBe(false)
  })

  it('accepts a public-looking name and an IP literal', () => {
    expect(isAcceptableHostname('files.example.org')).toBe(true)
    expect(isAcceptableHostname('93.184.216.34')).toBe(true)
  })
})

describe('parseOutboundUrl', () => {
  it.each([
    ['http://files.example.org/', 'invalid_url'],
    ['https://files.example.org:8080/', 'invalid_url'],
    ['https://user:pass@files.example.org/', 'invalid_url'],
    ['https://localhost/', 'invalid_url'],
    ['https://files/', 'invalid_url'],
    ['https://127.0.0.1/', 'blocked_address'],
    ['https://0x7f000001/', 'blocked_address'],
    ['https://2130706433/', 'blocked_address'],
    ['https://0177.0.0.1/', 'blocked_address'],
    ['https://[::ffff:127.0.0.1]/', 'blocked_address'],
    ['https://[fe80::1%25eth0]/', 'invalid_url'],
  ])('%s is refused as %s', (url, code) => {
    expect(codeOf(() => parseOutboundUrl(url))).toBe(code)
  })

  it('accepts 443 and 8443', () => {
    expect(parseOutboundUrl('https://files.example.org/x').port).toBe('')
    expect(parseOutboundUrl('https://files.example.org:8443/x').port).toBe(
      '8443'
    )
  })
})

describe('vetHostname and resolveVettedAddresses', () => {
  const lookupOf = answers => (name, options, cb) => {
    const list = answers(name)
    cb(null, list)
  }

  it('returns the vetted address for a name with a public answer', async () => {
    const lookupFn = lookupOf(() => [{ address: PUBLIC, family: 4 }])
    const address = await resolveVettedAddresses('files.example.org', {
      lookupFn,
      ownAddresses: new Set(),
    })
    expect(address).toBe(PUBLIC)
  })

  it('refuses the whole name when one answer is private', async () => {
    const lookupFn = lookupOf(() => [
      { address: PUBLIC, family: 4 },
      { address: '10.0.0.5', family: 4 },
    ])
    expect(
      await codeOfAsync(
        vetHostname('files.example.org', { lookupFn, ownAddresses: new Set() })
      )
    ).toBe('blocked_address')
  })

  it('refuses an answer that changes to a private address on a second lookup', async () => {
    let calls = 0
    const lookupFn = lookupOf(() => {
      calls += 1
      return [{ address: calls === 1 ? PUBLIC : '192.168.7.7', family: 4 }]
    })
    const first = await resolveVettedAddresses('files.example.org', {
      lookupFn,
      ownAddresses: new Set(),
    })
    expect(first).toBe(PUBLIC)
    expect(
      await codeOfAsync(
        resolveVettedAddresses('files.example.org', {
          lookupFn,
          ownAddresses: new Set(),
        })
      )
    ).toBe('blocked_address')
    expect(calls).toBe(2)
  })

  it('refuses a name with no answers and a name that fails to resolve', async () => {
    expect(
      await codeOfAsync(
        vetHostname('files.example.org', {
          lookupFn: lookupOf(() => []),
          ownAddresses: new Set(),
        })
      )
    ).toBe('dns_error')
    const failing = (name, options, cb) => cb(new Error('nope'))
    expect(
      await codeOfAsync(
        vetHostname('files.example.org', {
          lookupFn: failing,
          ownAddresses: new Set(),
        })
      )
    ).toBe('dns_error')
  })

  it('checks an IP literal without a lookup', async () => {
    let called = false
    const lookupFn = () => {
      called = true
    }
    const [first] = await vetHostname(PUBLIC, { lookupFn })
    expect(first.address).toBe(PUBLIC)
    expect(called).toBe(false)
  })
})

describe('internalHostnames', () => {
  it('collects the hosts of apis, mongo and redis settings', () => {
    const names = internalHostnames({
      apis: { web: { url: 'http://web:3000' }, docstore: { url: 'http://docstore:3016' } },
      mongo: { url: 'mongodb://mongo:27017,mongo2:27017/sharelatex?x=1' },
      redis: { web: { host: 'redis' } },
    })
    expect(names.sort()).toEqual(
      ['docstore', 'mongo', 'mongo2', 'redis', 'web'].sort()
    )
  })
})

describe('normalizeServerUrl', () => {
  it.each([
    ['cloud.example.org', 'https://cloud.example.org'],
    ['https://Cloud.example.org:443/?q=1#frag', 'https://cloud.example.org'],
    ['https://cloud.example.org:8443/', 'https://cloud.example.org:8443'],
  ])('%s becomes %s', (input, expected) => {
    expect(normalizeServerUrl(input)).toBe(expected)
  })

  it('keeps a subpath only when allowed, and strips the trailing slash', () => {
    expect(
      normalizeServerUrl('https://example.org/nextcloud/', { allowPath: true })
    ).toBe('https://example.org/nextcloud')
    expect(codeOf(() => normalizeServerUrl('https://example.org/nextcloud'))).toBe(
      'invalid_url'
    )
  })

  it.each([
    ['http://example.org'],
    ['https://u:p@example.org'],
    ['https://example.org:8080'],
    ['https://example.org/a%2Fb', { allowPath: true }],
    ['https://example.org/a\\b', { allowPath: true }],
    ['   '],
  ])('refuses %s', (input, opts = {}) => {
    expect(codeOf(() => normalizeServerUrl(input, opts))).toBe('invalid_url')
  })

  it('refuses a private literal as blocked_address', () => {
    expect(codeOf(() => normalizeServerUrl('https://10.0.0.1'))).toBe(
      'blocked_address'
    )
  })
})

describe('isWithinBase', () => {
  const base = 'https://example.org/nextcloud'

  it.each([
    ['https://example.org/nextcloud', true],
    ['https://example.org/nextcloud/remote.php/dav/files/a', true],
    ['https://example.org/nextcloud2/x', false],
    ['https://example.org/other', false],
    ['https://example.org/nextcloud/../other', false],
    ['https://example.org/nextcloud/%2e%2e/other', false],
    ['https://example.org/nextcloud/a%2Fb', false],
    ['https://example.org/nextcloud/a%5Cb', false],
    ['https://example.org/nextcloud/a\\..\\b', false],
    ['https://evil.example.org/nextcloud/x', false],
    ['https://example.org:8443/nextcloud/x', false],
    ['http://example.org/nextcloud/x', false],
    ['https://u:p@example.org/nextcloud/x', false],
  ])('%s within base is %s', (target, expected) => {
    expect(isWithinBase(target, base)).toBe(expected)
  })

  it('treats an origin-only base as covering the whole origin', () => {
    expect(isWithinBase('https://example.org/any/path', 'https://example.org')).toBe(
      true
    )
  })
})

describe('curloptResolveEntries', () => {
  it('builds the git -c entry with the vetted address', () => {
    expect(curloptResolveEntries('files.example.org', [PUBLIC])).toEqual([
      `http.curloptResolve=files.example.org:443:${PUBLIC}`,
    ])
  })

  it('brackets IPv6 addresses', () => {
    expect(
      curloptResolveEntries('git.example.org', ['2606:2800:220:1::248'], 8443)
    ).toEqual(['http.curloptResolve=git.example.org:8443:[2606:2800:220:1::248]'])
  })

  it('refuses a private address to pin', () => {
    expect(codeOf(() => curloptResolveEntries('x.example.org', ['10.0.0.1']))).toBe(
      'blocked_address'
    )
  })
})

describe('GuardedHttpError', () => {
  it('keeps the code and a generic message, and keeps details off the enumerable keys', () => {
    const err = new GuardedHttpError('blocked_address', { details: '10.0.0.1' })
    expect(err).toBeInstanceOf(Error)
    expect(err.code).toBe('blocked_address')
    expect(err.message).not.toContain('10.0.0.1')
    expect(err.details).toBe('10.0.0.1')
    expect(Object.keys(err)).not.toContain('details')
  })

  it('shows the same text for an invalid URL and a blocked address', () => {
    expect(new GuardedHttpError('invalid_url').message).toBe(
      new GuardedHttpError('blocked_address').message
    )
  })
})

describe('review: IPv4-mapped addresses fold to IPv4', () => {
  it('canonicalises the mapped form to the IPv4 text', () => {
    expect(canonicalAddress('::ffff:93.184.216.34')).toBe('93.184.216.34')
    expect(canonicalAddress('::ffff:5db8:d822')).toBe('93.184.216.34')
  })

  it('matches the mapped form against the own and internal lists', () => {
    const own = new Set(['93.184.216.34'])
    expect(isAddressAllowed('::ffff:93.184.216.34', { ownAddresses: own })).toBe(false)
    expect(isAddressAllowed('::ffff:93.184.216.34', { internalAddresses: own })).toBe(false)
  })
})
