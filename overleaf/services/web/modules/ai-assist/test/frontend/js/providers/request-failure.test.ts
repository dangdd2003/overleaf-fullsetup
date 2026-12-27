import { expect } from 'chai'
import { describeRequestFailure } from '../../../../frontend/js/features/ai-assist/providers/request-failure'

describe('describeRequestFailure', function () {
  const cases: Array<[{ code?: string; status?: number }, RegExp]> = [
    [{ code: 'providerAuth', status: 401 }, /could not authenticate/],
    [{ code: 'providerError', status: 403 }, /could not authenticate/],
    [{ code: 'providerError', status: 429 }, /reached its request limit/],
    [{ code: 'providerBusy', status: 429 }, /Too many requests/],
    [{ code: 'requestRefused', status: 403 }, /^Couldn’t finish this request\.$/],
    [{ code: 'providerError', status: 500 }, /having a problem right now/],
    [{ code: 'network', status: 502 }, /having a problem right now/],
    [{ code: 'ECONNREFUSED' }, /having a problem right now/],
    [{ code: 'ETIMEDOUT' }, /did not respond in time/],
    [{ code: 'providerTimeout' }, /did not respond in time/],
    [{ code: 'providerStream', status: 502 }, /cut off before it was finished/],
    [{ code: 'providerStream' }, /cut off before it was finished/],
    [{ code: 'outputTruncated' }, /reached the length limit/],
    [{ code: 'emptyReply' }, /returned no text/],
    [{ code: 'network' }, /connection to the server was interrupted/],
    [{ code: 'providerError' }, /^Couldn’t finish this request\.$/],
    [{ code: 'runFailed' }, /^Couldn’t finish this request\.$/],
  ]

  for (const [error, expected] of cases) {
    it(`words ${error.code} ${error.status ?? ''}`.trim(), function () {
      expect(describeRequestFailure(error)).to.match(expected)
    })
  }

  it('never repeats what the provider sent', function () {
    const error = { code: 'providerError', status: 500, message: 'http://10.0.0.1 sk-secret' }
    expect(describeRequestFailure(error)).to.not.match(/10\.0\.0\.1|sk-secret/)
  })
})
