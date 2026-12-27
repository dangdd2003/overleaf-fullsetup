import { expect } from 'chai'
import { render, screen, fireEvent } from '@testing-library/react'
import McpOptions, {
  isSensitiveHeaderKey,
  draftFromMcp,
  mcpOptionsFromDraft,
} from '../../../../frontend/js/features/ai-assist/components/mcp-options'

describe('McpOptions', function () {
  describe('isSensitiveHeaderKey', function () {
    it('detects authorization and api key headers as sensitive', function () {
      expect(isSensitiveHeaderKey('Authorization')).to.be.true
      expect(isSensitiveHeaderKey('authorization')).to.be.true
      expect(isSensitiveHeaderKey('Proxy-Authorization')).to.be.true
      expect(isSensitiveHeaderKey('x-api-key')).to.be.true
      expect(isSensitiveHeaderKey('X-Api-Key')).to.be.true
      expect(isSensitiveHeaderKey('api-key')).to.be.true
      expect(isSensitiveHeaderKey('apiKey')).to.be.true
      expect(isSensitiveHeaderKey('auth-token')).to.be.true
      expect(isSensitiveHeaderKey('secret')).to.be.true
      expect(isSensitiveHeaderKey('token')).to.be.true
      expect(isSensitiveHeaderKey('bearer')).to.be.true
    })

    it('identifies standard headers as non-sensitive', function () {
      expect(isSensitiveHeaderKey('Content-Type')).to.be.false
      expect(isSensitiveHeaderKey('Accept')).to.be.false
      expect(isSensitiveHeaderKey('User-Agent')).to.be.false
      expect(isSensitiveHeaderKey('X-Custom-Env')).to.be.false
      expect(isSensitiveHeaderKey('')).to.be.false
    })
  })

  describe('draftFromMcp and mcpOptionsFromDraft', function () {
    it('round-trips serverUrls and custom headers', function () {
      const config = {
        enabled: true,
        serverUrls: ['https://mcp.lan/search'],
        headers: [{ key: 'Content-Type', value: 'application/json' }],
      }

      const draft = draftFromMcp(config)
      expect(draft.serverUrls).to.equal('https://mcp.lan/search')
      expect(draft.headers).to.equal('Content-Type: application/json')

      const options = mcpOptionsFromDraft(draft)
      expect(options.serverUrls).to.deep.equal(['https://mcp.lan/search'])
      expect(options.headers).to.deep.equal([
        { key: 'Content-Type', value: 'application/json' },
      ])
    })
  })

  describe('legacy bearerToken', function () {
    it('becomes an Authorization header so saving keeps it', function () {
      const draft = draftFromMcp({
        enabled: true,
        serverUrls: ['https://search.lan/v1/search'],
        bearerToken: 'legacy-token',
      })
      expect(draft.headers).to.equal('Authorization: Bearer legacy-token')
      expect(mcpOptionsFromDraft(draft).headers).to.deep.equal([
        { key: 'Authorization', value: 'Bearer legacy-token' },
      ])
    })

    it('does not override an Authorization header already set', function () {
      const draft = draftFromMcp({
        enabled: true,
        serverUrls: ['https://search.lan/v1/search'],
        bearerToken: 'legacy-token',
        headers: [{ key: 'authorization', value: 'Bearer header-token' }],
      })
      expect(draft.headers).to.equal('authorization: Bearer header-token')
    })

    it('stays the saved token while it is masked', function () {
      const draft = draftFromMcp({
        enabled: true,
        serverUrls: ['https://search.lan/v1/search'],
        bearerToken: '••••••••',
      })
      expect(mcpOptionsFromDraft(draft)).to.deep.equal({
        serverUrls: ['https://search.lan/v1/search'],
        bearerToken: '••••••••',
      })
      draft.headers = 'Authorization: Bearer new'
      expect(mcpOptionsFromDraft(draft)).to.deep.equal({
        serverUrls: ['https://search.lan/v1/search'],
        headers: [{ key: 'Authorization', value: 'Bearer new' }],
      })
    })
  })

  it('takes pasted addresses and headers', function () {
    let draft = draftFromMcp()
    const { rerender } = render(
      <McpOptions value={draft} onChange={next => (draft = next)} />
    )
    const paste = (label: string, value: string) => {
      fireEvent.input(screen.getByLabelText(label), {
        target: { value },
        inputType: 'insertFromPaste',
      })
      rerender(<McpOptions value={draft} onChange={next => (draft = next)} />)
    }
    paste('Instance URLs', 'https://a.lan/mcp, https://b.lan/mcp')
    paste('Custom headers', 'Accept: text/html, */*, X-Api-Key: abc')
    expect(draft.serverUrls).to.equal('https://a.lan/mcp\nhttps://b.lan/mcp')
    expect(screen.getByText('2 endpoints')).to.exist
    expect(mcpOptionsFromDraft(draft)).to.deep.equal({
      serverUrls: ['https://a.lan/mcp', 'https://b.lan/mcp'],
      headers: [
        { key: 'Accept', value: 'text/html, */*' },
        { key: 'X-Api-Key', value: 'abc' },
      ],
    })
  })
})
