#let title = "The title of your article"
#let authors = (
  (name: "First Author", affiliation: "Department, University", email: "first@example.org"),
  (name: "Second Author", affiliation: "Institute, City", email: "second@example.org"),
)

#set document(title: title, author: authors.map(a => a.name))
#set page(paper: "a4", margin: (x: 2.5cm, y: 3cm), numbering: "1")
#set par(justify: true)
#set text(size: 11pt, lang: "en")
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")
#show heading: set block(above: 1.6em, below: 1em)

#align(center)[
  #text(size: 17pt, weight: "bold", title)
  #v(1em)
  #grid(
    columns: (1fr,) * authors.len(),
    column-gutter: 1em,
    ..authors.map(a => [
      #a.name \
      #text(size: 9.5pt)[#a.affiliation \ #a.email]
    ]),
  )
]

#v(1.5em)
#pad(x: 1.5cm)[
  #align(center)[*Abstract*]
  Say in a few sentences what the problem is, what you did and what you found.
  A reader should be able to decide from this paragraph whether to read on.
]
#v(1em)

= Introduction
Introduce the subject and say why it matters. Cite earlier work with its key from
`refs.bib`, such as @book-example and @article-example. @sec-method describes the
method and @tab-results lists the results.

= Method <sec-method>
Describe what you did so that others can repeat it. Equations are numbered, and
@eq-mean can be referred to by its label:

$ overline(x) = 1 / n sum_(i = 1)^n x_i $ <eq-mean>

= Results
#figure(
  table(
    columns: 3,
    align: (left, right, right),
    stroke: none,
    table.hline(),
    [Method], [Error], [Time (s)],
    table.hline(stroke: 0.5pt),
    [Baseline], [0.142], [3.1],
    [Proposed], [0.087], [2.4],
    table.hline(),
  ),
  caption: [Error and running time of both methods.],
) <tab-results>

= Conclusion
Summarise the result, name its limits and say what should be done next.

#bibliography("refs.bib")
