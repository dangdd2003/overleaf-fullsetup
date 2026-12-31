# Builds the TeX Live images. Run from this folder, e.g. for TeX Live 2021:
#   docker buildx bake full-2021 --load

variable "REGISTRY" {
  default = "dangdoan2003"
}

# The server to download TeX Live packages from first, e.g. a CTAN mirror near you
variable "TEXLIVE_MIRROR" {
  default = ""
}

# The Ubuntu version of each year. For a new year, copy the folder of the last one
# and add it here. The slim image names its year itself
variable "YEARS" {
  default = {
    "2019" = "20.04"
    "2020" = "20.04"
    "2021" = "20.04"
    "2022" = "22.04"
    "2023" = "22.04"
    "2024" = "24.04"
    "2025" = "24.04"
    "2026" = "26.04"
  }
}

group "default" {
  targets = ["full-2026"]
}

# Steps of the images below, not images of their own: the TeX Live packages of a
# year, and Google Fonts
target "tlnet" {
  matrix     = { year = keys(YEARS) }
  name       = "tlnet-${year}"
  dockerfile = "data/tlnet/Dockerfile"
  args       = { YEAR = year, TEXLIVE_MIRROR = TEXLIVE_MIRROR }
}

target "fonts" {
  dockerfile = "data/fonts/Dockerfile"
}

target "phitex" {
  matrix     = { version = distinct(values(YEARS)) }
  name       = "phitex-${replace(version, ".", "-")}"
  dockerfile = "phitex/Dockerfile"
  args       = { UBUNTU = version }
}

# System packages, fonts and R of an Ubuntu version, which its years share. The
# name of a target cannot have a dot: base-20-04
target "base" {
  matrix     = { version = distinct(values(YEARS)) }
  name       = "base-${replace(version, ".", "-")}"
  dockerfile = "base/${version}/Dockerfile"
  contexts   = { fonts = "target:fonts" }
  tags       = ["${REGISTRY}/texlive-base:${version}"]
}

target "full" {
  matrix     = { year = keys(YEARS) }
  name       = "full-${year}"
  dockerfile = "${year}/Dockerfile"
  contexts = {
    base   = "target:base-${replace(YEARS[year], ".", "-")}"
    tlnet  = "target:tlnet-${year}"
    phitex = "target:phitex-${replace(YEARS[year], ".", "-")}"
  }
  tags = ["${REGISTRY}/texlive-full:${year}"]
}

# A small TeX Live 2026 for the dev server, never published
target "slim" {
  dockerfile = "slim/Dockerfile"
  contexts = {
    tlnet  = "target:tlnet-2026"
    phitex = "target:phitex-26-04"
  }
  tags = ["${REGISTRY}/texlive-slim:2026"]
}
