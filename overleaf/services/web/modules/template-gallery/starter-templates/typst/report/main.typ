#let title = "The title of your thesis"
#let author = "Your Name"
#let institution = "Name of your university"
#let degree = "A thesis submitted for the degree of Master of Science"
#let date = "June 2026"

#set document(title: title, author: author)
#set page(paper: "a4", margin: (x: 3cm, y: 3cm))
#set par(justify: true)
#set text(size: 11pt, lang: "en")

// Title page
#align(center)[
  #v(3cm)
  #text(size: 13pt, institution)
  #v(3cm)
  #text(size: 22pt, weight: "bold", title)
  #v(1.5cm)
  #text(size: 14pt, author)
  #v(1fr)
  #degree \
  #date
]
#pagebreak()

#set page(numbering: "i")
#counter(page).update(1)
#show heading: set block(below: 1.2em)

#heading(outlined: false)[Abstract]
Summarise the question, the approach and the main results on one page.

#pagebreak()
#outline(depth: 2, indent: 1.5em)
#pagebreak()

#set page(numbering: "1")
#counter(page).update(1)
#set heading(numbering: "1.1")
// every chapter starts on a new page
#show heading.where(level: 1): it => {
  pagebreak(weak: true)
  v(1.5cm)
  text(size: 20pt, it)
  v(0.8cm)
}
#show heading.where(level: 2): set block(above: 1.6em, below: 1em)

#include "chapters/introduction.typ"
#include "chapters/method.typ"
#include "chapters/conclusion.typ"

#bibliography("refs.bib")
