import Settings from '@overleaf/settings'

/** The one document of the collection, null when empty. */
export const store = { doc: null }

/** A collection of one document, with the unique _id of MongoDB. */
export async function getCollectionInternal() {
  return {
    findOne: async () => store.doc && { ...store.doc },
    insertOne: async doc => {
      if (store.doc) {
        throw Object.assign(new Error('duplicate key'), { code: 11000 })
      }
      store.doc = doc
    },
    updateOne: async (filter, { $set }) => {
      if (store.doc.encryptedKey === filter.encryptedKey) {
        Object.assign(store.doc, $set)
      }
    },
  }
}

export function useSecret(secret) {
  Settings.mcpEncryptorOptions = secret && {
    cipherLabel: '2027.1-v3',
    cipherPasswords: { '2027.1-v3': secret },
  }
}

useSecret('generated-secret-0123456789abcdef')
