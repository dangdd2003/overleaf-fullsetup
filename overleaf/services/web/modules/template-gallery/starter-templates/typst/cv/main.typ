#let name = "Your Name"
#let accent = rgb("#1f4e79")

#set document(title: name + " - CV", author: name)
#set page(paper: "a4", margin: (x: 2cm, y: 1.8cm))
#set text(size: 10.5pt, lang: "en")

#show heading: it => block(width: 100%, above: 1.6em, below: 1em)[
  #text(size: 12pt, fill: accent, upper(it.body))
  #v(-0.7em)
  #line(length: 100%, stroke: 0.6pt + accent)
]

// One position or degree: what, where and when, then the details
#let entry(title, place, dates, body) = block(above: 1.2em)[
  #grid(
    columns: (1fr, auto),
    [*#title*, #place],
    text(fill: luma(90), dates),
  )
  #body
]

#align(center)[
  #text(size: 24pt, weight: "bold", fill: accent, name) \
  #v(0.2em)
  Example City #h(0.6em) | #h(0.6em) +00 123 456 789 #h(0.6em) | #h(0.6em)
  your.name\@example.org #h(0.6em) | #h(0.6em) example.org
]

= Profile
Two or three sentences about what you do, what you are good at and what you are
looking for.

= Experience
#entry("Software Engineer", "Example Company", "2023 – now")[
  - Say what you achieved, with numbers where you can.
  - Start each point with a verb: built, led, reduced, designed.
]
#entry("Junior Developer", "Sample Studio", "2021 – 2023")[
  - Maintained the public website and its tests.
  - Cut the build time from twelve minutes to four.
]

= Education
#entry("MSc Computer Science", "Example University", "2019 – 2021")[
  Thesis: the title of your thesis.
]
#entry("BSc Mathematics", "Sample University", "2016 – 2019")[]

= Skills
#grid(
  columns: (auto, 1fr),
  column-gutter: 1.5em,
  row-gutter: 0.8em,
  [*Programming*], [Python, TypeScript, SQL],
  [*Tools*], [Git, Linux, Docker],
  [*Languages*], [English (fluent), French (intermediate)],
)
