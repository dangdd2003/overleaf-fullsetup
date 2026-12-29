/* eslint-disable
    no-unused-vars,
    n/no-deprecated-api,
*/
// TODO: This file was created by bulk-decaffeinate.
// Fix any style issues and re-enable lint.
/*
 * decaffeinate suggestions:
 * DS101: Remove unnecessary use of Array.from
 * DS102: Remove unnecessary code created because of implicit returns
 * DS207: Consider shorter variations of null checks
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
import fs from 'node:fs'
import logger from '@overleaf/logger'
import { promisifyMultiResult } from '@overleaf/promise-utils'
let SafeReader

export default SafeReader = {
  // safely read up to size bytes from a file and return result as a
  // string. What is not a plain file (see UntrustedFiles) counts as missing.

  readFile(file, size, encoding, callback) {
    if (callback == null) {
      callback = function () {}
    }
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
    const flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK
    return fs.open(file, flags, function (err, fd) {
      if (err != null && ['ENOENT', 'ELOOP', 'ENXIO'].includes(err.code)) {
        return callback(null, '', 0)
      }
      if (err != null) {
        return callback(err)
      }

      // safely return always closing the file
      const callbackWithClose = (err, ...result) =>
        fs.close(fd, function (err1) {
          if (err != null) {
            return callback(err)
          }
          if (err1 != null) {
            return callback(err1)
          }
          return callback(null, ...Array.from(result))
        })
      return fs.fstat(fd, function (err, stat) {
        if (err != null) {
          return callbackWithClose(err)
        }
        if (!stat.isFile()) {
          return callbackWithClose(null, '', 0)
        }
        const buff = Buffer.alloc(size) // fills with zeroes by default
        return fs.read(
          fd,
          buff,
          0,
          buff.length,
          0,
          function (err, bytesRead, buffer) {
            if (err != null) {
              return callbackWithClose(err)
            }
            const result = buffer.toString(encoding, 0, bytesRead)
            return callbackWithClose(null, result, bytesRead)
          }
        )
      })
    })
  },
}

SafeReader.promises = {
  readFile: promisifyMultiResult(SafeReader.readFile, ['result', 'bytesRead']),
}
