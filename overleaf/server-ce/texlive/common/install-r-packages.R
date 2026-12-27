#!/usr/bin/env Rscript

# Installs R packages at fixed versions
#
# Usage: install-r-packages.R <list>
#
# The list has a line "snapshot <date>", the CRAN snapshot to install from, a line
# "bioconductor <version>", then a line "<package> <version>" for every package,
# those that others depend on too. A version may be older than that of the
# snapshot. For a newer one, add the date of a snapshot that has it

lines <- trimws(sub("#.*", "", readLines(commandArgs(trailingOnly=TRUE)[1])))
lines <- strsplit(lines[lines != ""], "[[:space:]]+")
versions <- setNames(vapply(lines, `[`, "", 2), vapply(lines, `[`, "", 1))
cran <- sprintf("https://packagemanager.posit.co/cran/__linux__/%s/%s",
                system(". /etc/os-release; echo $VERSION_CODENAME", intern=TRUE), versions[["snapshot"]])
repos <- c(CRAN=cran, BioC=sprintf("https://bioconductor.org/packages/%s/bioc", versions[["bioconductor"]]))
versions <- versions[!names(versions) %in% c("snapshot", "bioconductor")]

# The server sends built packages to an R that it has them for, else sources
agent <- sprintf("R/%s R (%s)", getRversion(),
                 paste(getRversion(), R.version$platform, R.version$arch, R.version$os))
options(HTTPUserAgent=agent, timeout=600)
available <- available.packages(contriburl=contrib.url(repos))

unmet <- function() {
    present <- installed.packages()[, "Version"]
    versions[!(present[names(versions)] == versions) %in% TRUE]
}
wanted <- unmet()
file <- paste0(names(wanted), "_", wanted, ".tar.gz")
row <- match(paste(names(wanted), wanted), paste(available[, "Package"], available[, "Version"]))
urls <- ifelse(is.na(row),
               paste(cran, "src/contrib/Archive", names(wanted), file, sep="/"),
               paste(available[row, "Repository"], file, sep="/"))
newer <- vapply(lines, `[`, "", 3)[match(names(wanted), vapply(lines, `[`, "", 1))]
urls <- ifelse(is.na(newer), urls, paste(dirname(cran), newer, "src/contrib", file, sep="/"))

# install.packages() would download them one at a time, so it gets a folder
folder <- file.path(tempdir(), "src", "contrib")
dir.create(folder, recursive=TRUE)
path <- file.path(folder, file)
for (attempt in 1:3) {
    todo <- which(file.size(path) %in% c(NA, 0))
    for (part in split(todo, ceiling(seq_along(todo) / 50))) {
        try(download.file(urls[part], path[part], method="libcurl", quiet=TRUE))
    }
}
tools::write_PACKAGES(folder, type="source")
install.packages(names(wanted), lib="/usr/local/lib/R/site-library",
                 contriburl=paste0("file://", folder), Ncpus=parallel::detectCores())

# Every package can be installed on amd64. arm64 builds some from source, which
# not all of them can
wanted <- unmet()
if (length(wanted)) {
    message("Not installed: ", paste(names(wanted), wanted, collapse=", "))
    if (R.version$arch == "x86_64") quit(status=1)
}
for (package in c("knitr", "rmarkdown", "kableExtra")) loadNamespace(package)
