# Builds sharelatex and sharelatex-slim from the unified multi-stage Dockerfile.
# Run from the overleaf/ folder:
#   docker buildx bake -f server-ce/docker-bake.hcl

variable "OVERLEAF_BASE_TAG" {
  default = "dangdoan2003/sharelatex-base:latest"
}

variable "NODE_VERSION" {
  default = "24.20.0"
}

variable "TEXLIVE_MIRROR" {
  default = "https://mirrors.mit.edu/CTAN/systems/texlive/tlnet"
}

group "default" {
  targets = ["sharelatex", "sharelatex-slim"]
}

target "sharelatex-slim" {
  context    = "."
  dockerfile = "server-ce/Dockerfile"
  target     = "slim"
  args = {
    OVERLEAF_BASE_TAG = OVERLEAF_BASE_TAG
    NODE_VERSION      = NODE_VERSION
  }
}

target "sharelatex" {
  context    = "."
  dockerfile = "server-ce/Dockerfile"
  target     = "full"
  args = {
    OVERLEAF_BASE_TAG = OVERLEAF_BASE_TAG
    NODE_VERSION      = NODE_VERSION
    TEXLIVE_MIRROR    = TEXLIVE_MIRROR
  }
}
