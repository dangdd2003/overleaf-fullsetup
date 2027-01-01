import { describe, it, expect } from 'vitest'
import { validateRepoRef as shared } from '../../../app/src/RepoRef.mjs'
import { validateRepoRef as gitea } from '../../../../gitea-sync/app/src/GiteaRepoRef.mjs'
import { validateRepoRef as gitlab } from '../../../../gitlab-sync/app/src/GitLabRepoRef.mjs'

const ACCEPTED = [
  'main', 'feature/intro', 'dev+review', 'release#2', 'v@next', '_main', '@x',
  '+x', 'a{b}', 'r\u00e9sum\u00e9', '\u5206\u652f', 'x.locked', 'a'.repeat(250),
]
const REFUSED = [
  'a'.repeat(251), '@', 'HEAD', 'a b', 'a\tb', 'a\nb', 'a\u0000b', 'a\u007fb', 'a~1', 'a^',
  'a:b', 'a?', 'a*', 'a[1]', 'a\\b', 'a..b', 'a@{1}', 'a//b', '-upload-pack=x',
  '/a', 'a/', 'a.', '.a', 'a/.b', 'a.lock', 'a.lock/b', '\ud800', ['main'],
]

describe.each([['shared', shared], ['Gitea', gitea], ['GitLab', gitlab]])(
  '%s branch names',
  (_label, validate) => {
    const check = branch => () => validate({ owner: 'alice', name: 'paper', branch })

    it.each(ACCEPTED)('accepts %j', branch => {
      expect(check(branch)).not.toThrow()
    })

    it.each(REFUSED)('refuses %j', branch => {
      expect(check(branch)).toThrow('invalid branch name')
    })
  }
)
