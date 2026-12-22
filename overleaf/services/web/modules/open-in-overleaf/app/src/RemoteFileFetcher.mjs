import RemoteFileFetcher, {
  RemoteFetchError,
} from '../../../../app/src/infrastructure/RemoteFileFetcher.mjs'
import OpenInOverleafError from './OpenInOverleafError.mjs'

// The guarded fetcher lives in core, because URL linked files use it too. Its
// failures become import errors that the visitor can act on.
function toImportError(err) {
  return err instanceof RemoteFetchError
    ? new OpenInOverleafError(err.key, err.vars)
    : err
}

async function fetchToFile(rawUrl, path, budget, parentSignal) {
  try {
    return await RemoteFileFetcher.fetchToFile(
      rawUrl,
      path,
      budget,
      parentSignal
    )
  } catch (err) {
    throw toImportError(err)
  }
}

function tooLarge() {
  return toImportError(RemoteFileFetcher.tooLarge())
}

export default {
  fetchToFile,
  isBlockedAddress: RemoteFileFetcher.isBlockedAddress,
  tooLarge,
}
