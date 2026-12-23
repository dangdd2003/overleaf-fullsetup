import { expressify } from '@overleaf/promise-utils'
import {
  getLiveSection,
  getSection,
  getTable,
  noteOpening,
  refreshSection,
  sectionKeys,
} from './stats/AdminStats.mjs'

function send(res, body) {
  if (!body) return res.sendStatus(404)
  res.json(body)
}

/** One section, or the names of all sections that are on. The page asks for the
 * names once, when it is opened. */
async function getStats(req, res) {
  const { section } = req.query
  if (section === undefined) {
    noteOpening()
    return res.json({ sections: sectionKeys() })
  }
  send(res, await getSection(section))
}

async function getLiveStats(req, res) {
  send(res, await getLiveSection())
}

async function refreshStats(req, res) {
  send(res, await refreshSection(req.params.section))
}

async function getStatsTable(req, res) {
  const { section, part } = req.params
  const { list, ...query } = req.query
  send(res, await getTable({ section, part, list }, query))
}

export default {
  getStats: expressify(getStats),
  getLiveStats: expressify(getLiveStats),
  refreshStats: expressify(refreshStats),
  getStatsTable: expressify(getStatsTable),
}
