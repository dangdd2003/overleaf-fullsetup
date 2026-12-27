import mongoose from 'mongoose'

const CONFIG_ID = 'credits'
const MAX_ALLOWANCE = 1_000_000
const MAX_EXPIRY_DAYS = 3650

const schema = new mongoose.Schema(
  { _id: String, monthlyAllowance: Number, topUpExpiryDays: Number },
  { collection: 'aiAssistCreditsConfig', bufferCommands: false }
)
const Model =
  mongoose.models.AiAssistCreditsConfig ||
  mongoose.model('AiAssistCreditsConfig', schema)

// A site that saved nothing has these. `monthlyAllowance` null: no monthly
// limit. `topUpExpiryDays` null: extra credits never expire.
export const DEFAULT_CREDITS_CONFIG = Object.freeze({
  monthlyAllowance: null,
  topUpExpiryDays: 365,
})

function invalid(name) {
  return Object.assign(new Error(`Invalid ${name}`), { status: 400 })
}

function isBlank(value) {
  return value == null || (typeof value === 'string' && !value.trim())
}

function wholeNumber(value, name, min, max) {
  const n =
    typeof value === 'number' || (typeof value === 'string' && !isBlank(value))
      ? Number(value)
      : NaN
  if (!Number.isSafeInteger(n) || n < min || n > max) throw invalid(name)
  return n
}

/** Whole monthly credits from 0 to 1,000,000. Zero leaves only extra credits; empty means no limit. */
export const normalizeAllowance = value =>
  isBlank(value) ? null : wholeNumber(value, 'monthly credits', 0, MAX_ALLOWANCE)

/** Whole days until extra credits expire; null or empty for never. */
export const normalizeExpiryDays = value =>
  isBlank(value) ? null : wholeNumber(value, 'credit expiry days', 1, MAX_EXPIRY_DAYS)

export class CreditsConfigStore {
  constructor({ model = Model } = {}) {
    this.model = model
  }

  async getCreditsConfig() {
    const doc = await this.model.findById(CONFIG_ID).lean().exec()
    return {
      monthlyAllowance: doc && Object.hasOwn(doc, 'monthlyAllowance')
        ? doc.monthlyAllowance
        : DEFAULT_CREDITS_CONFIG.monthlyAllowance,
      topUpExpiryDays:
        doc?.topUpExpiryDays === undefined
          ? DEFAULT_CREDITS_CONFIG.topUpExpiryDays
          : doc.topUpExpiryDays,
    }
  }

  /** Saves the settings that are in the input; the others stay as they are. */
  async saveCreditsConfig(input) {
    if (!input || typeof input !== 'object') throw invalid('credit settings')
    const set = {}
    if (Object.hasOwn(input, 'monthlyAllowance')) {
      set.monthlyAllowance = normalizeAllowance(input.monthlyAllowance)
    }
    if (Object.hasOwn(input, 'topUpExpiryDays')) {
      set.topUpExpiryDays = normalizeExpiryDays(input.topUpExpiryDays)
    }
    if (Object.keys(set).length > 0) {
      await this.model.updateOne({ _id: CONFIG_ID }, { $set: set }, { upsert: true }).exec()
    }
    return this.getCreditsConfig()
  }
}

export default new CreditsConfigStore()
