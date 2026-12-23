// The credit collections use lowercase hex strings, including in wallet and
// credit cycle keys. Core models still use ObjectId.
export function toUserIdString(id) {
  return String(id ?? '').toLowerCase()
}

// Calculate anniversaries from the original instant, including clamped months.
export function creditCycle(now, anchor) {
  const anniversary = offset => {
    const month = now.getUTCMonth() + offset
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), month + 1, 0)).getUTCDate()
    return new Date(Date.UTC(now.getUTCFullYear(), month, Math.min(anchor.getUTCDate(), lastDay),
      anchor.getUTCHours(), anchor.getUTCMinutes(), anchor.getUTCSeconds(), anchor.getUTCMilliseconds()))
  }
  const current = anniversary(0)
  return current <= now
    ? { start: current, end: anniversary(1) }
    : { start: anniversary(-1), end: current }
}

function anniversaryPeriod(uid, now, anchor) {
  const { start, end } = creditCycle(now, anchor)
  return { id: `${uid}:${start.toISOString()}`, start, end }
}

// A delayed request can precede the pinned window. Use an issued period if
// possible, otherwise clip its anniversary to the two neighboring periods.
async function historicalPeriod(coll, uid, now, anchor, nextStart) {
  const earliest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1))
  const latest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1))
  const docs = await coll.find({ userId: uid, cycleStart: { $gte: earliest, $lte: latest } },
    { projection: { cycleStart: 1, cycleEnd: 1 } }).sort({ cycleStart: -1 }).toArray()
  let { start, end } = creditCycle(now, anchor)
  for (const doc of docs) {
    if (doc.cycleStart > now) {
      if (doc.cycleStart < nextStart) nextStart = doc.cycleStart
      continue
    }
    if (doc.cycleEnd > now) {
      start = doc.cycleStart
      end = doc.cycleEnd
    } else if (doc.cycleEnd > start) {
      start = doc.cycleEnd
    }
    break
  }
  return { id: `${uid}:${start.toISOString()}`, start, end: end > nextStart ? nextStart : end }
}

// Pin the first observed anniversary. Concurrent readers re-read the winner;
// later calendar months on that same schedule require no additional writes.
// `allowance` is the monthly credits an admin set for this user, null without one.
export async function resolveLedger(coll, userId, now, getSignupAnchor, state = null) {
  const uid = toUserIdString(userId)
  const stateId = `${uid}:current`
  for (;; state = null) {
    state ??= await coll.findOne({ _id: stateId })
    if (!state) {
      const anchor = await getSignupAnchor()
      try {
        await coll.updateOne({ _id: stateId }, { $setOnInsert: {
          userId: uid, ...anniversaryPeriod(uid, now, anchor), anchor,
        } }, { upsert: true })
      } catch (err) {
        if (err.code !== 11000) throw err
      }
      continue
    }
    const { id, start, end, allowance = null } = state
    if (now < start) return { ...(await historicalPeriod(coll, uid, now, state.anchor, start)), allowance }
    if (now < end) return { id, start, end, allowance }
    return { ...anniversaryPeriod(uid, now, state.anchor), allowance }
  }
}
