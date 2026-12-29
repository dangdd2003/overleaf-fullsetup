#let title = "The title of your talk"
#let author = "Your Name"
#let event = "Conference or course, June 2026"
#let accent = rgb("#1f4e79")

#set document(title: title, author: author)
#set page(paper: "presentation-16-9", margin: (x: 2cm, top: 1.8cm, bottom: 1.5cm))
#set text(size: 22pt, lang: "en")

// Title slide
#align(center + horizon)[
  #text(size: 40pt, weight: "bold", fill: accent, title)
  #v(1em)
  #author \
  #text(size: 18pt, fill: luma(90), event)
]

#set page(numbering: "1 / 1", number-align: right)
// each "=" heading starts a new slide
#show heading.where(level: 1): it => {
  pagebreak(weak: true)
  block(below: 1.2em, text(size: 30pt, fill: accent, it.body))
}

= Outline
+ The question
+ The approach
+ The results
+ What comes next

= The question
- Put one idea on each slide.
- Use a few short points, and say the rest aloud.
- Start a slide with a `=` heading.

= The approach
#grid(
  columns: (1fr, 1fr),
  column-gutter: 1.5cm,
  [
    *Before*
    - Done by hand
    - Slow to check
    - Hard to repeat
  ],
  [
    *After*
    - Done by a script
    - Checked on every change
    - The same result each time
  ],
)

= The results
The mean of $n$ measurements:

$ overline(x) = 1 / n sum_(i = 1)^n x_i $

#align(center, table(
  columns: 3,
  inset: 10pt,
  [*Method*], [*Error*], [*Time*],
  [Baseline], [0.142], [3.1 s],
  [Proposed], [0.087], [2.4 s],
))

= Thank you
#align(center + horizon)[
  Questions? \
  your.name\@example.org
]
