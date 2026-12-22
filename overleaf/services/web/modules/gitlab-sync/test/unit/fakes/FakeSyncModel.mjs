// In-memory stand-in for a mongoose model, covering only the query shapes the
// credential managers use: findOne, findOneAndUpdate (upsert), updateOne with
// $or lease conditions, and deleteOne.

function _matchesLease(value, clause, now) {
  if (clause.refreshLeaseExpiresAt === null) return value == null
  if ('$exists' in (clause.refreshLeaseExpiresAt || {})) return value === undefined
  if (clause.refreshLeaseExpiresAt && '$lt' in clause.refreshLeaseExpiresAt) {
    return value instanceof Date && value < clause.refreshLeaseExpiresAt.$lt
  }
  return false
}

export function createFakeModel() {
  const store = new Map()
  const model = {
    __store: store,
    __reset() {
      store.clear()
    },
    async findOne({ user_id }) {
      const doc = store.get(String(user_id))
      return doc ? { ...doc } : null
    },
    async findOneAndUpdate({ user_id }, { $set }) {
      const key = String(user_id)
      const doc = { ...(store.get(key) || {}), ...$set }
      store.set(key, doc)
      return { ...doc }
    },
    async updateOne(filter, { $set }) {
      const key = String(filter.user_id)
      const doc = store.get(key)
      if (!doc) return { modifiedCount: 0 }
      if (filter.$or) {
        const now = new Date()
        const ok = filter.$or.some(clause => {
          const [field] = Object.keys(clause)
          return _matchesLease(doc[field], clause, now)
        })
        if (!ok) return { modifiedCount: 0 }
      }
      store.set(key, { ...doc, ...$set })
      return { modifiedCount: 1 }
    },
    async deleteOne({ user_id }) {
      store.delete(String(user_id))
    },
  }
  return model
}
