# Builds the TeX Live images. Run from this folder, e.g. for TeX Live 2021:
#   docker buildx bake full-2021 --load

variable "REGISTRY" {
  default = "dangdoan2003"
}

# For a new year, copy the folder of the last one and add it here. The slim
# image, and the tag "latest" (.github/workflows/texlive.yaml), name their year
# themselves
variable "YEARS" {
  default = ["2019", "2020", "2021", "2022", "2023", "2024", "2025", "2026"]
}

group "default" {
  targets = ["full-2026"]
}

# Steps of the images below, not images of their own: the TeX Live packages of a
# year, and Google Fonts
target "tlnet" {
  matrix     = { year = YEARS }
  name       = "tlnet-${year}"
  dockerfile = "data/tlnet/Dockerfile"
  args       = { YEAR = year }
}

target "fonts" {
  dockerfile = "data/fonts/Dockerfile"
}

# System packages, fonts and R of a year
target "base" {
  matrix     = { year = YEARS }
  name       = "base-${year}"
  dockerfile = "${year}/base.Dockerfile"
  contexts   = { fonts = "target:fonts" }
  tags       = ["${REGISTRY}/texlive-base:${year}"]
}

target "full" {
  matrix     = { year = YEARS }
  name       = "full-${year}"
  dockerfile = "${year}/Dockerfile"
  contexts = {
    base  = "target:base-${year}"
    tlnet = "target:tlnet-${year}"
  }
  tags = ["${REGISTRY}/texlive-full:${year}"]
}

# A small TeX Live 2026 for the dev server, never published
target "slim" {
  dockerfile = "slim/Dockerfile"
  contexts   = { tlnet = "target:tlnet-2026" }
  tags       = ["${REGISTRY}/texlive-slim:2026"]
}
