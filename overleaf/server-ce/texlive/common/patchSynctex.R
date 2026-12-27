#!/usr/bin/env Rscript

# Makes a SyncTeX file point to the .Rtex, .Rnw and .Rmd files that .tex files
# were made from:
#   patchSynctex.R <output file without extension> <.tex file> <R file> ...
# and prints the errors that knitr put in the .tex files instead of stopping
# Adapted from https://github.com/EmmanuelCharpentier/patchSynctex

readText <- function(file) {
    iconv(readLines(file, warn=FALSE), "UTF-8", "UTF-8", sub="")
}

# The file and line of every line of an R file, with its child documents in place
readSource <- function(file, parents=character()) {
    text <- readText(file)
    parts <- list()
    from <- 1
    for (i in grep("child\\s*[=:]|knit_child\\(", text)) {
        quoted <- regmatches(text[i], gregexpr("[\"'][^\"']+[\"']", text[i]))[[1]]
        children <- gsub("[\"']", "", quoted)
        if (dirname(file) != ".") children <- file.path(dirname(file), children)
        children <- children[file_test("-f", children)]
        children <- setdiff(children, c(file, parents))
        if (length(children) == 0) next
        parts <- c(parts, list(sourceLines(file, from, i, text)),
                   lapply(children, readSource, parents=c(file, parents)))
        from <- i + 1
    }
    do.call(rbind, c(parts, list(sourceLines(file, from, length(text), text))))
}

sourceLines <- function(file, from, to, text) {
    lines <- seq_len(max(0, to - from + 1)) + from - 1
    data.frame(file=rep(file, length(lines)), line=lines, text=text[lines],
               stringsAsFactors=FALSE)
}

# The R line of every .tex line, as knitr recorded it. It knows no child documents
readConcordance <- function(tex) {
    file <- sub("\\.tex$", "-concordance.tex", tex)
    if (!file.exists(file)) return(NULL)
    text <- sub("^.*:%", "", paste(readText(file), collapse=" "))
    numbers <- as.integer(strsplit(trimws(gsub("[^-0-9]+", " ", text)), " ")[[1]])
    pairs <- matrix(numbers[-1], nrow=2)
    cumsum(c(numbers[1], rep(pairs[2, ], pairs[1, ])[-1]))
}

# The text of a line without markup, so that Markdown, R and LaTeX compare equal
plainText <- function(x) {
    x <- gsub("\\{#[^}]*\\}|\\\\label\\{[^}]*\\}|\\\\[A-Za-z]+", "", x)
    tolower(gsub("[^[:alnum:]]", "", x))
}

# The source line of every .tex line, by the longest sequence of lines with the
# same text. The lines between those count on from the one before, in its file
alignLines <- function(tex, source) {
    files <- source$file
    tex <- plainText(tex)
    source <- plainText(source$text)
    i <- which(tex != "" & tex %in% source)
    j <- which(source != "" & source %in% tex)
    score <- matrix(0L, length(i) + 1, length(j) + 1)
    for (row in seq_along(i)) {
        same <- ifelse(source[j] == tex[i[row]], nchar(tex[i[row]]), 0L)
        diagonal <- score[row, seq_along(j)] + same
        score[row + 1, ] <- cummax(pmax(score[row, ], c(0L, diagonal)))
    }
    texLine <- sourceLine <- integer()
    row <- length(i)
    column <- length(j)
    while (row > 0 && column > 0) {
        if (score[row + 1, column + 1] == score[row, column + 1]) {
            row <- row - 1
        } else if (score[row + 1, column + 1] == score[row + 1, column]) {
            column <- column - 1
        } else {
            texLine <- c(i[row], texLine)
            sourceLine <- c(j[column], sourceLine)
            row <- row - 1
            column <- column - 1
        }
    }
    before <- findInterval(seq_along(tex), texLine) + 1
    first <- c(1, sourceLine)[before]
    last <- pmax(first, c(sourceLine, length(source) + 1)[before] - 1)
    rows <- pmin(first + seq_along(tex) - c(1, texLine)[before], last)
    ifelse(files[rows] == files[first], rows, first)
}

# Without /./ and /../, as SyncTeX compares the names of files
tidyPath <- function(path) {
    path <- gsub("/(\\./)+", "/", path)
    while (any(grepl("/[^/]+/\\.\\./", path))) {
        path <- sub("/[^/]+/\\.\\./", "/", path)
    }
    path
}

# The row of the source for every .tex line
sourceRows <- function(tex, source) {
    concordance <- readConcordance(tex)
    if (is.null(concordance) || length(unique(source$file)) > 1) {
        alignLines(readText(tex), source)
    } else {
        pmin(pmax(concordance, 1), nrow(source))
    }
}

# knitr prints an error in a chunk into the document and goes on. Such errors go
# to the log too, unless the document asks for them with error=TRUE
printErrors <- function(tex, source, rows) {
    asked <- "\\berror\\s*[=:]\\s*(T|TRUE|true)\\b"
    if (grepl(paste0("opts_chunk\\$set\\([^)]*", asked), paste(source$text, collapse=" "))) return()
    text <- readText(tex)
    for (i in grep("\\color{errorcolor}{", text, fixed=TRUE)) {
        chunk <- grep("^\\s*(<<.*>>=|%+\\s*begin\\.rcode)", source$text[seq_len(rows[i])])
        row <- if (length(chunk)) max(chunk) else rows[i]
        options <- grep("^\\s*#\\|", source$text[seq(row, rows[i])], value=TRUE)
        if (any(grepl(asked, c(source$text[row], options)))) next
        message <- sub("^.*\\\\color\\{errorcolor\\}\\{(.*)\\}\\}.*$", "\\1", text[i])
        message <- gsub("\\\\", "\n", message, fixed=TRUE)
        message <- gsub("\\textbackslash{}", "\\", message, fixed=TRUE)
        message <- gsub("\\textasciicircum{}", "^", message, fixed=TRUE)
        message <- gsub("\\textasciitilde{}", "~", message, fixed=TRUE)
        message <- gsub("\"{}", "\"", message, fixed=TRUE)
        message <- gsub("\\\\([^[:alnum:]\n])", "\\1", message)
        message <- gsub("(^|\n)## ?", "\\1", message)
        cat("Quitting from ", source$file[row], ":", source$line[row], "-", source$line[rows[i]],
            "\n", message, "\n", sep="")
    }
}

patchFile <- function(lines, tex, rFile, source, rows) {
    inputs <- grep("^Input:[0-9]+:", lines, useBytes=TRUE)
    paths <- sub("^Input:[0-9]+:", "", lines[inputs], useBytes=TRUE)
    tags <- as.integer(sub("^Input:([0-9]+):.*", "\\1", lines[inputs], useBytes=TRUE))
    matching <- which(normalizePath(paths, mustWork=FALSE) ==
                      normalizePath(tex, mustWork=FALSE))
    if (length(matching) == 0) return(lines)

    nextTag <- max(tags) + 1
    newInputs <- character()
    for (k in matching) {
        folder <- if (endsWith(paths[k], tex)) {
            substr(paths[k], 1, nchar(paths[k]) - nchar(tex))
        } else {
            paste0(getwd(), "/")
        }
        files <- unique(c(rFile, source$file))
        fileTags <- c(tags[k], nextTag + seq_along(files[-1]) - 1)
        nextTag <- nextTag + length(files) - 1
        names <- paste0("Input:", fileTags, ":", tidyPath(paste0(folder, files)))
        lines[inputs[k]] <- names[1]
        newInputs <- c(newInputs, names[-1])

        records <- grep(paste0("^[xkgvhr$([]", tags[k], ",[0-9]+[,:]"), lines, useBytes=TRUE)
        texLine <- as.integer(sub("^.[0-9]+,([0-9]+).*", "\\1", lines[records], useBytes=TRUE))
        row <- rows[pmin(pmax(texLine, 1), length(rows))]
        lines[records] <- paste0(
            substr(lines[records], 1, 1),
            fileTags[match(source$file[row], files)], ",", source$line[row],
            sub("^.[0-9]+,[0-9]+", "", lines[records], useBytes=TRUE))
    }
    append(lines, newInputs, after=inputs[1] - 1)
}

args <- commandArgs(trailingOnly=TRUE)
syncFile <- paste0(args[1], ".synctex.gz")
lines <- if (file.exists(syncFile)) readLines(syncFile, warn=FALSE)
for (i in seq(2, length(args), 2)) {
    if (!file.exists(args[i])) next
    source <- readSource(args[i + 1])
    rows <- sourceRows(args[i], source)
    printErrors(args[i], source, rows)
    if (!is.null(lines)) lines <- patchFile(lines, args[i], args[i + 1], source, rows)
}
if (!is.null(lines)) {
    out <- gzfile(syncFile, "wb")
    writeLines(lines, out, useBytes=TRUE)
    close(out)
}
