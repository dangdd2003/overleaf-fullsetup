#let doc-title = <%= typst_string(project_name) %>
#let doc-author = <%= typst_string((user.first_name || '') + ' ' + (user.last_name || '')) %>
#let doc-date = <%= typst_string(month + ' ' + year) %>

#set document(title: doc-title, author: doc-author)
#set page(paper: "us-letter", numbering: "1")
#set heading(numbering: "1.1")

#align(center)[
  #text(size: 1.6em, doc-title)

  #doc-author

  #doc-date
]

= Introduction

