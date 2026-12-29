= Method <chap-method>

== Data
Describe the material you worked with: where it comes from, how much there is
and what you left out.

== Model
Explain the approach. Display equations go between dollar signs with spaces:

$ y = beta_0 + beta_1 x + epsilon $

== Results
#figure(
  table(
    columns: 3,
    align: (left, right, right),
    stroke: none,
    table.hline(),
    [Data set], [Samples], [Accuracy],
    table.hline(stroke: 0.5pt),
    [Training], [8 000], [94.1 %],
    [Test], [2 000], [91.7 %],
    table.hline(),
  ),
  caption: [Accuracy on each data set.],
)
