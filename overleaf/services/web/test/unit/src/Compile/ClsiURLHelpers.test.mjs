import { describe, expect, it } from 'vitest'
import { getOutputFileURL } from '../../../../app/src/Features/Compile/ClsiURLHelpers.mjs'

const PROJECT_ID = '0123456789abcdef01234567'
const USER_ID = '89abcdef0123456789abcdef'
const BUILD_ID = '18cbe8cf6a6-41b21fd2c7d3a5e0'

describe('ClsiURLHelpers', function () {
  describe('getOutputFileURL', function () {
    it.each([null, undefined])(
      'leaves out the CLSI server when it is %s',
      function (clsiServerId) {
        const url = getOutputFileURL(
          PROJECT_ID,
          USER_ID,
          BUILD_ID,
          'output.pdf',
          clsiServerId
        )
        expect(url.pathname).to.equal(
          `/project/${PROJECT_ID}/user/${USER_ID}/build/${BUILD_ID}/output/output.pdf`
        )
        expect(url.search).to.equal('')
      }
    )
  })
})
