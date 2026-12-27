import { describe, expect, it } from 'vitest'
import { Project } from '../../../../app/src/models/Project.mjs'

describe('Project model', function () {
  // Without the field in the schema, the project of an uploaded template shows
  // up in the user's projects and is not removed after a crash
  it('keeps the mark of a temporary template import', function () {
    const project = new Project({ name: 'cv', temporaryTemplateImport: true })
    expect(project.toObject().temporaryTemplateImport).to.equal(true)
  })
})
