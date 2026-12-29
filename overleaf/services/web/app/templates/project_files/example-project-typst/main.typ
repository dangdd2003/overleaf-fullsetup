// Text after two slashes is a comment: it does not show in the PDF.
/* A comment can also
   span several lines. */

// Page setup: paper size, margins and page numbers
// Replace "us-letter" with "a4" for UK/EU standard size
#set page(
  paper: "us-letter",
  margin: (x: 3cm, y: 2cm),
  numbering: "1",
)

// Replace "en" with e.g. "es" to change the document language
#set text(lang: "en")
#set par(justify: true)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")

// Links, references and citations in blue
#show link: set text(fill: blue)
#show ref: set text(fill: blue)
#show cite: set text(fill: blue)

#set document(title: "Your Paper", author: "You")

#align(center)[
  #text(size: 1.6em)[Your Paper]

  You

  #v(1em)
  *Abstract*
]

#pad(x: 1cm)[Your abstract.]

= Introduction <sec-introduction>

Your introduction goes here! Simply start writing your document and use the Recompile button to view the updated PDF preview. Examples of commonly used commands and features are listed below, to help you get started.

Once you're familiar with the editor, you can find various project settings in the Overleaf menu, accessed via the button in the very top left of the editor.

= Some examples to get started

== How to create Sections and Subsections

Simply start a line with `=` for a section and `==` for a subsection, as in this example document! All the formatting and numbering is handled automatically.

To refer to a section, give it a label such as `<sec-introduction>` after its heading, then write `@sec-introduction` in the text. For example, you are reading an example that follows @sec-introduction.

== How to include Figures

First you have to upload the image file from your computer using the upload link in the file-tree menu. Then use the `image` function to include it in your document. Use the `figure` function and its caption to add a number and a caption to your figure. See the code for @fig-frog in this section for an example.

Note that with `placement: auto` your figure will be moved to the top or the bottom of a page, taking into account other figures or tables that may be close by. Remove this line to keep the figure exactly where you wrote it.

#figure(
  image("frog.jpg", width: 25%),
  placement: auto,
  caption: [This frog was uploaded via the file-tree menu.],
) <fig-frog>

== How to add Tables

Use the `table` function inside a `figure` for numbered tables --- see @tab-widgets, for example.

#figure(
  table(
    columns: 2,
    align: (left, right),
    [Item], [Quantity],
    [Widgets], [42],
    [Gadgets], [13],
  ),
  caption: [An example table.],
) <tab-widgets>

== How to add Comments and Track Changes

Comments can be added to your project by highlighting some text and clicking "Add comment" in the top right of the editor pane. To view existing comments, click on the Review menu in the toolbar above. To reply to a comment, click on the Reply button in the lower right corner of the comment. You can close the Review pane by clicking its name on the toolbar when you're done reviewing for the time being.

Track changes can be toggled on or off using the option at the top of the Review pane. Track changes allow you to keep track of every change made to the document, along with the person making the change.

== How to add Lists

You can make lists with automatic numbering ...

+ Like this,
+ and like this.

... or bullet points ...

- Like this,
- and like this.

== How to write Mathematics

Typst is great at typesetting mathematics. Let $X_1, X_2, dots, X_n$ be a sequence of independent and identically distributed random variables with $"E"[X_i] = mu$ and $"Var"[X_i] = sigma^2 < oo$, and let

$ S_n = (X_1 + X_2 + dots.c + X_n) / n = 1 / n sum_i^n X_i $ <eq-mean>

denote their mean, as defined in @eq-mean. Then as $n$ approaches infinity, the random variables $sqrt(n) (S_n - mu)$ converge in distribution to a normal $cal(N)(0, sigma^2)$.

== How to change the margins and paper size

Usually the template you're using will have the page margins and paper size set correctly for that use-case. For example, if you're using a journal article template provided by the journal publisher, that template will be formatted according to their requirements. In these cases, it's best not to alter the margins directly.

If however you're using a more general template, such as this one, and would like to alter the margins, a common way to do so is via `set page`. You can find it at the top of this example file.

== How to change the document language and spell check settings

Typst supports many different languages, including multiple different languages within one document.

To configure the document language, simply edit the `lang` option of `set text` at the top of this example project.

To change the spell check language, simply open the Overleaf menu at the top left of the editor window, scroll down to the spell check setting, and adjust accordingly.

== How to add Citations and a References List

You can simply upload a `.bib` file containing your BibTeX entries, created with a tool such as JabRef. You can then cite entries from it, like this: @greenwade93. Just remember to add `bibliography` with the filename of the `.bib` where the list should appear.

== Good luck!

We hope you find Overleaf useful!

#bibliography("sample.bib", title: "References")
