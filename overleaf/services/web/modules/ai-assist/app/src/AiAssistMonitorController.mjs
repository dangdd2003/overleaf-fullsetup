import { User } from '../../../../app/src/models/User.mjs'
import control from './AiAssistRunControl.mjs'
import registry from './AiAssistRequestRegistry.mjs'

async function list(req, res) {
  res.set('Cache-Control', 'private, no-store')
  const [closed, requests] = await Promise.all([
    control.requestsClosed(),
    registry.list(),
  ])
  // Resolve display names only on an admin read. Redis stores IDs, not email.
  const ids = new Set(
    requests.map(row => row.user).filter(id => /^[a-f\d]{24}$/i.test(id))
  )
  const users = ids.size
    ? await User.find({ _id: { $in: [...ids] } }, { email: 1 })
        .lean()
        .exec()
    : []
  const emails = new Map(users.map(user => [String(user._id), user.email]))
  let connections = 0
  for (const row of requests) {
    row.user = emails.get(row.user) || row.user
    connections += row.children.length + Number(row.isCall)
    for (const child of row.children) child.user = row.user
  }
  res.json({ closed, requests, connections })
}

async function stop(req, res) {
  const id = req.params.requestId
  if (!/^[a-f\d-]{36}$/.test(id) || !(await registry.stop(id))) {
    return res.sendStatus(404)
  }
  res.status(202).json({ ok: true })
}

async function stopAll(req, res) {
  await registry.stop()
  res.status(202).json({ ok: true })
}

export default { list, stop, stopAll }
