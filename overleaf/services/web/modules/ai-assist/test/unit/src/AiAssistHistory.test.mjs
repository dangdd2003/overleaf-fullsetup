import { describe, it, expect, vi } from 'vitest'
import { RequestFailedError } from '@overleaf/fetch-utils'
import {
  formatTime,
  getHistoryDiff,
  isTimeZone,
  listHistory,
  parseDate,
} from '../../../app/src/AiAssistHistory.mjs'

const HCM = 'Asia/Ho_Chi_Minh'
const ann = { first_name: 'Ann', last_name: 'Lee' }
const bo = { email: 'bo@example.com' }
const at = time => Date.parse(`${time}Z`)

/** One update of `users`, from `start`, lasting a minute. */
function update(toV, start, users, extra = {}) {
  const ts = at(start)
  return {
    fromV: toV - 1,
    toV,
    meta: { users, start_ts: ts, end_ts: ts + 60_000 },
    pathnames: ['main.tex'],
    project_ops: [],
    ...extra,
  }
}

/** A history that serves the given pages of updates, newest first. */
function historyOf(...pages) {
  return {
    getUpdates: vi.fn(async ({ before = 0 }) => ({
      updates: pages[before],
      ...(before + 1 < pages.length ? { nextBeforeTimestamp: before + 1 } : {}),
    })),
  }
}

const list = (history, args = {}, timeZone = 'UTC') =>
  listHistory(history, args, { timeZone })

describe('history dates', () => {
  it('reads a date in the zone of the user, and writes it back the same', () => {
    const start = parseDate('2026-12-22T20:15', HCM)
    expect(start).toBe(at('2026-12-22T13:15:00'))
    expect(formatTime(start, HCM)).toBe('2026-12-22 20:15')
  })

  it('takes a day without a time from its start to its end', () => {
    expect(parseDate('2026-12-22', HCM)).toBe(at('2026-12-21T17:00:00'))
    expect(parseDate('2026-12-22', HCM, { endOfDay: true })).toBe(
      at('2026-12-22T17:00:00')
    )
  })

  it('follows a change to summer time', () => {
    expect(parseDate('2026-03-29T01:30', 'Europe/Berlin')).toBe(
      at('2026-03-29T00:30:00')
    )
    expect(parseDate('2026-03-29T04:00', 'Europe/Berlin')).toBe(
      at('2026-03-29T02:00:00')
    )
  })

  it('refuses what is no date', () => {
    for (const value of ['yesterday', '2026-02-30', '2026-12-22T25:00', '', 5]) {
      expect(parseDate(value, 'UTC'), String(value)).toBe(null)
    }
  })

  it('knows a time zone from any other text', () => {
    expect(isTimeZone(HCM)).toBe(true)
    expect(isTimeZone('Mars/Base')).toBe(false)
    expect(isTimeZone(null)).toBe(false)
  })
})

describe('listHistory', () => {
  it('gives one row per file, with every author', async () => {
    const result = await list(
      historyOf([
        update(4, '2026-12-22T12:00:00', [bo], { pathnames: ['main.tex'] }),
        update(3, '2026-12-22T11:00:00', [ann, bo], { pathnames: ['a.tex'] }),
        update(2, '2026-12-22T10:00:00', [ann], { pathnames: ['main.tex'] }),
        update(1, '2026-12-22T09:59:00', [ann], {
          pathnames: [],
          project_ops: [{ add: { pathname: 'main.tex' } }],
        }),
      ])
    )
    expect(result).toMatchObject({
      from: null,
      firstVersion: 0,
      lastVersion: 4,
      versions: 4,
      sessionCount: 3,
      fileCount: 2,
      omitted: 0,
    })
    expect(result.files).toEqual([
      {
        path: 'main.tex',
        changes: ['added', 'edited'],
        fromVersion: 0,
        toVersion: 4,
        sessions: 2,
        authors: ['Ann Lee', 'bo'],
        lastTime: '2026-12-22 12:01',
      },
      expect.objectContaining({ path: 'a.tex', authors: ['Ann Lee', 'bo'] }),
    ])
  })

  it('joins edits of one file by the same people under 30 minutes apart', async () => {
    const result = await list(
      historyOf([
        update(5, '2026-12-22T11:31:00', [ann]),
        update(4, '2026-12-22T10:40:00', [bo]),
        update(3, '2026-12-22T10:30:00', [ann]),
        update(2, '2026-12-22T10:20:00', [bo], { pathnames: ['a.tex'] }),
        update(1, '2026-12-22T10:10:00', [ann]),
      ]),
      { path: '/main.tex' }
    )
    expect(
      result.sessions.map(s => [s.start, s.end, s.authors, s.fromVersion, s.toVersion])
    ).toEqual([
      ['2026-12-22 11:31', '2026-12-22 11:32', ['Ann Lee'], 4, 5],
      ['2026-12-22 10:40', '2026-12-22 10:41', ['bo'], 3, 4],
      ['2026-12-22 10:10', '2026-12-22 10:31', ['Ann Lee'], 0, 3],
    ])
    expect(result.versions).toBe(4)
  })

  it('keeps to the period, and stops reading once past its start', async () => {
    const history = historyOf(
      [
        update(4, '2026-12-23T01:00:00', [ann]),
        update(3, '2026-12-22T15:00:00', [bo]),
        update(2, '2026-12-21T10:00:00', [ann]),
      ],
      [update(1, '2026-12-20T10:00:00', [ann])]
    )
    // The 22nd in this zone is 17:00 on the 21st to 17:00 on the 22nd in UTC
    const result = await list(
      history,
      { startDate: '2026-12-22', endDate: '2026-12-22' },
      HCM
    )
    expect(result.files.map(file => file.authors)).toEqual([['bo']])
    expect(result.from).toBe('2026-12-22 00:00')
    expect(result.files[0].lastTime).toBe('2026-12-22 22:01')
    expect(history.getUpdates).toHaveBeenCalledTimes(1)
  })

  it('follows a file back through a rename', async () => {
    const updates = [
      update(3, '2026-12-22T12:00:00', [ann], { pathnames: ['new.tex'] }),
      update(2, '2026-12-22T11:00:00', [ann], {
        pathnames: [],
        project_ops: [{ rename: { pathname: 'old.tex', newPathname: 'new.tex' } }],
      }),
      update(1, '2026-12-22T10:00:00', [bo], { pathnames: ['old.tex'] }),
    ]
    for (const path of ['new.tex', 'old.tex']) {
      const result = await list(historyOf(updates), { path })
      expect(result.path).toBe('new.tex')
      expect(result.sessions).toHaveLength(3)
      expect(result.sessions[1].changes).toEqual(['renamed from old.tex'])
      expect(result.sessions[2]).toMatchObject({
        authors: ['bo'],
        pathThen: 'old.tex',
      })
    }
  })

  it('names system, anonymous and unknown authors', async () => {
    const result = await list(
      historyOf([
        update(3, '2026-12-22T12:00:00', [null], { pathnames: ['c.tex'] }),
        update(2, '2026-12-22T11:00:00', [undefined], { pathnames: ['b.tex'] }),
        {
          ...update(1, '2026-12-22T10:00:00', []),
          meta: {
            users: [],
            origin: { kind: 'history-resync' },
            start_ts: at('2026-12-22T10:00:00'),
            end_ts: at('2026-12-22T10:00:00'),
          },
        },
      ])
    )
    expect(result.files.map(file => file.authors)).toEqual([
      ['Anonymous'],
      ['Unknown user'],
      ['System'],
    ])
  })

  it('stops after a number of pages and says how far back it got', async () => {
    let version = 100
    const history = {
      getUpdates: vi.fn(async () => ({
        updates: [
          update(version, `2026-12-22T00:${String(version-- % 60).padStart(2, '0')}:00`, [ann]),
        ],
        nextBeforeTimestamp: version,
      })),
    }
    const result = await list(history)
    expect(history.getUpdates).toHaveBeenCalledTimes(20)
    expect(result.versions).toBe(20)
    expect(result.readBackTo).toBe('2026-12-22 00:21')
  })

  it('explains a date it cannot use', async () => {
    const history = historyOf([])
    expect((await list(history, { startDate: 'last night' })).error).toMatch(
      /^Invalid startDate.*YYYY-MM-DD/
    )
    expect((await list(history, { endDate: '1/2/26' })).error).toMatch(/^Invalid endDate/)
    expect(
      (await list(history, { startDate: '2026-12-22', endDate: '2026-12-20' })).error
    ).toMatch(/^startDate must be before/)
    expect(history.getUpdates).not.toHaveBeenCalled()
  })
})

describe('getHistoryDiff', () => {
  const meta = user => ({ meta: { users: [user] } })
  const diffOf = diff => ({ getDiff: vi.fn(async () => ({ diff })) })
  const args = { path: '/main.tex', fromVersion: 3, toVersion: 7 }

  it('gives each change on the lines of the newer version, with its author', async () => {
    const history = diffOf([
      { u: 'one\n' },
      { d: 'old\n', ...meta(ann) },
      { i: 'two\nthree\n', ...meta(bo) },
      { u: 'four\n' },
      { i: 'five', ...meta(ann) },
    ])
    const result = await getHistoryDiff(history, args)
    expect(history.getDiff).toHaveBeenCalledWith({
      path: 'main.tex',
      from: 3,
      to: 7,
      signal: undefined,
    })
    expect(
      result.changes.map(c => [c.type, c.startLine, c.endLine, c.text, c.authors])
    ).toEqual([
      ['deleted', 2, 2, 'old\n', ['Ann Lee']],
      ['added', 2, 3, 'two\nthree\n', ['bo']],
      ['added', 5, 5, 'five', ['Ann Lee']],
    ])
  })

  it('answers a long diff with a map, and the lines asked for with their text', async () => {
    const long = Array.from({ length: 400 }, (_, i) => `line ${i} ${'x'.repeat(40)}`)
    const history = diffOf([
      { i: `${long.join('\n')}\n`, ...meta(ann) },
      { u: 'same\n'.repeat(50) },
      { d: 'gone', ...meta(bo) },
    ])
    const map = await getHistoryDiff(history, args)
    expect(map.changes).toBeUndefined()
    expect(map.changeCount).toBe(2)
    expect(map.ranges).toEqual([
      expect.objectContaining({ startLine: 1, endLine: 400, authors: ['Ann Lee'] }),
      expect.objectContaining({ startLine: 451, deletedChars: 4, authors: ['bo'] }),
    ])

    const part = await getHistoryDiff(history, { ...args, startLine: 10, endLine: 11 })
    expect(part.changes).toHaveLength(1)
    expect(part.changes[0]).toMatchObject({
      startLine: 10,
      endLine: 11,
      text: `${long[9]}\n${long[10]}`,
    })
  })

  it('says where to carry on when the lines asked for are still too long', async () => {
    const history = diffOf([{ i: 'x\n'.repeat(10_000), ...meta(ann) }])
    const first = await getHistoryDiff(history, { ...args, startLine: 1 })
    expect(first.nextStartLine).toBe(6001)
    const second = await getHistoryDiff(history, {
      ...args,
      startLine: first.nextStartLine,
    })
    expect(second.changes[0].startLine).toBe(6001)
    expect(second.nextStartLine).toBeUndefined()
  })

  it('says when the file is binary', async () => {
    const result = await getHistoryDiff(diffOf({ binary: true }), args)
    expect(result.binary).toBe(true)
  })

  it('explains versions and paths it cannot use', async () => {
    const history = diffOf([])
    for (const wrong of [
      { ...args, fromVersion: 7 },
      { ...args, toVersion: '9' },
      { ...args, path: undefined },
      { ...args, startLine: 5, endLine: 2 },
    ]) {
      expect((await getHistoryDiff(history, wrong)).error).toBeTruthy()
    }
    expect(history.getDiff).not.toHaveBeenCalled()

    history.getDiff.mockRejectedValue(
      new RequestFailedError('http://history', {}, { status: 404 }, '')
    )
    expect((await getHistoryDiff(history, args)).error).toContain('list_history')
  })
})
