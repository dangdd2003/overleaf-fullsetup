import ContactUsModal from '../../frontend/js/components/contact-us-modal'

function themeColor(element: Element, token: string) {
  const doc = element.ownerDocument
  const probe = doc.createElement('span')
  probe.style.color = `var(${token})`
  doc.body.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
}

describe('Contact us modal', function () {
  afterEach(function () {
    cy.get('body').invoke('removeAttr', 'data-theme')
  })

  for (const theme of ['light', 'default']) {
    it(`themes all fields and labels in the ${theme} theme`, function () {
      cy.get('body').invoke('attr', 'data-theme', theme)
      cy.mount(
        <ContactUsModal
          show
          handleHide={cy.stub()}
          autofillProjectUrl={false}
        />
      )
      cy.findByRole('dialog').should('be.visible')
      cy.get('.contact-modal .form-label')
        .should('have.length', 5)
        .each(label => {
          expect(label.css('font-weight')).to.equal(
            theme === 'light' ? '600' : '700'
          )
          expect(label.css('color')).to.equal(
            themeColor(label[0], '--content-secondary-themed')
          )
        })
      cy.findByRole('combobox').then(select => {
        const background = select.css('background-color')
        expect(background).to.equal(
          themeColor(select[0], '--bg-primary-themed')
        )
        cy.get('.contact-modal .form-control')
          .should('have.length', 4)
          .each(field => {
            cy.wrap(field).should('have.css', 'background-color', background)
            cy.wrap(field)
              .focus()
              .should('have.css', 'background-color', background)
          })
      })
      cy.findByRole('button', { name: 'Send message' }).should(button => {
        expect(button.css('background-color')).to.equal(
          themeColor(button[0], '--bg-accent-01')
        )
      })
    })
  }
})
