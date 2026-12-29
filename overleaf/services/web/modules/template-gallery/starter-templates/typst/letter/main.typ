// Change these values, then write the text of the letter below
#let sender = [
  *Your Name* \
  12 Example Street \
  12345 Example City \
  your.name\@example.org
]
#let recipient = [
  Ms Jane Recipient \
  Example Company Ltd \
  34 Sample Road \
  67890 Sample Town
]
#let date = "3 June 2026"
#let subject = "Application for the position of research assistant"

#set page(paper: "a4", margin: (x: 2.5cm, y: 2.5cm))
#set text(size: 11pt, lang: "en")
#set par(justify: true)

#align(right, sender)
#v(1cm)
#recipient
#v(1cm)
#align(right, date)
#v(0.5cm)
*#subject*
#v(0.5cm)

Dear Ms Recipient,

I am writing to apply for the position of research assistant that you advertised
on your website. Say in the first paragraph why you write and how you learned
about the matter.

Use the middle of the letter for what the reader needs to know: your experience,
the facts of your request, or the events you are writing about. Keep each
paragraph to one point.

End by saying what you expect to happen next, and when. I look forward to hearing
from you.

#v(0.5cm)
Yours sincerely,
#v(1.8cm)
Your Name

#v(1.5cm)
Enclosures: curriculum vitae, two references
