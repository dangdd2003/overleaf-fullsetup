import { CacheLoader } from 'cache-flow'

const KEY = 'setting'

/**
 * A shared setting, read from Mongo at most once a minute in every process.
 * The process that changes it has to call invalidate() after the write.
 *
 * Everyone gets the same object: it must not be changed. Not for permissions,
 * logins or documents.
 */
export class SettingCache extends CacheLoader {
  /**
   * @param {string} name
   * @param {() => Promise<any>} readFromMongo
   */
  constructor(name, readFromMongo) {
    super(name, {
      expirationTime: 60, // 1min in seconds
    })
    this.readFromMongo = readFromMongo
    this.version = 0
  }

  // In an object, because cache-flow reads null and false again every time
  async load() {
    const version = this.version
    return { version, value: await this.readFromMongo() }
  }

  serialize(value) {
    return value
  }

  deserialize(value) {
    return value
  }

  async read() {
    let entry = await this.get(KEY)
    // A read that began before a change may have the old value
    while (entry.version !== this.version) entry = await this.get(KEY, true)
    return entry.value
  }

  invalidate() {
    this.version++
  }
}
