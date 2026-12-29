"""Installs releases of Typst as /usr/local/bin/typst-<version>, and the newest
also as typst.

versions.txt has them, the newest last: the version, and the SHA-256 of its
x86_64 and aarch64 archive.

Usage: python3 install-typst.py <versions.txt>
"""

import hashlib
import io
import os
import subprocess
import sys
import tarfile
import time
import urllib.request

BIN = "/usr/local/bin"


def download(url):
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except OSError:
            if attempt == 4:
                raise
            time.sleep(2**attempt)


def install_program(version, *checksums):
    machine = os.uname().machine
    folder = f"typst-{machine}-unknown-linux-musl"
    url = f"https://github.com/typst/typst/releases/download/v{version}/{folder}.tar.xz"
    data = download(url)
    checksum = checksums[("x86_64", "aarch64").index(machine)]
    if hashlib.sha256(data).hexdigest() != checksum:
        sys.exit(f"wrong checksum: {url}")
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        program = archive.extractfile(f"{folder}/typst").read()
    with open(f"{BIN}/typst-{version}", "wb") as file:
        file.write(program)
    os.chmod(f"{BIN}/typst-{version}", 0o755)
    subprocess.run([f"{BIN}/typst-{version}", "--version"], check=True)


with open(sys.argv[1]) as file:
    for line in file:
        version, *checksums = line.split()
        install_program(version, *checksums)
os.symlink(f"typst-{version}", f"{BIN}/typst")
