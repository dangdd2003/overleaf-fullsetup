import { expect } from 'chai'
import { isValidDetachMessage } from '@/shared/utils/detach-message'

const origin = 'https://editor.example'
const compileDomain = 'https://compiles.example'
const path = '/project/project1/build/123-abc/output/output.pdf'
const valid = (event: string, value: unknown, role = 'detacher') =>
  isValidDetachMessage({ event, data: { value }, role }, 'project1', origin, compileDomain)

describe('detached PDF messages', function () {
  it('accepts project PDFs, including cached and zoned output, and clearing the preview', function () {
    expect(valid('state-pdfFile', { pdfUrl: `${origin}${path}?compileGroup=standard` })).to.be.true
    expect(valid('state-pdfFile', {
      pdfUrl: `${compileDomain}/zone/a${path.replace('/build', '/user/u1/build')}`,
      pdfDownloadUrl: `/download${path.replace('/output/', '/output/cached/')}`,
    })).to.be.true
    expect(valid('state-pdfFile', undefined)).to.be.true
    expect(valid('state-pdfViewer', 'native')).to.be.true
    expect(valid('state-pdfViewer', 'pdfjs')).to.be.true
  })

  it('rejects untrusted origins, unrelated paths, projects and download links', function () {
    for (const pdfUrl of [
      `https://other.example${path}`,
      `//other.example${path}`,
      `${origin}/other`,
      path.replace('project1', 'project2'),
      'data:,test',
      {},
    ]) {
      expect(valid('state-pdfFile', { pdfUrl })).to.be.false
    }
    expect(valid('state-pdfFile', { pdfUrl: path, pdfDownloadUrl: `https://other.example/download${path}` })).to.be.false
  })

  it('only accepts viewer updates from the editor with a known viewer', function () {
    expect(valid('state-pdfViewer', 'native', 'detached')).to.be.false
    expect(valid('state-pdfViewer', 'other')).to.be.false
    expect(isValidDetachMessage(null, 'project1', origin)).to.be.false
    expect(isValidDetachMessage({ role: 'detacher', event: 'state-pdfFile' }, 'project1', origin)).to.be.false
  })

  it('checks the URLs of pages and of the whole-document reply', function () {
    const page = path.replace('output.pdf', 'page-0123456789abcdef.pdf')
    const pages = (url: string) => ({ id: 1, pages: [{ page: 1, url }] })
    expect(valid('state-compiledPages', pages(`${compileDomain}${page}`))).to.be.true
    expect(valid('state-compiledPages', undefined)).to.be.true
    for (const url of [
      `https://other.example${page}`,
      page.replace('project1', 'project2'),
      path,
    ]) {
      expect(valid('state-compiledPages', pages(url))).to.be.false
    }
    expect(valid('state-compiledPages', pages(page), 'detached')).to.be.false

    expect(valid('state-wholeDocumentReply', { id: 'a' })).to.be.true
    expect(valid('state-wholeDocumentReply', { id: 'a', url: `/download${path}` })).to.be.true
    expect(valid('state-wholeDocumentReply', { id: 'a', url: `https://other.example/download${path}` })).to.be.false
  })
})
