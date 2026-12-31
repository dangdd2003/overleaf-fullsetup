#!/usr/bin/env python3
"""Downloads the TeX Live packages of one year for the architecture that this runs
on, for installing without a network.

Usage: fetch-tlnet.py <tlnet.txt> <folder> <cache>

The first line of tlnet.txt is the date of a snapshot of texlive.info. Each line
after it takes one package from a later snapshot:
  <package> <YYYY/MM/DD> <revision>
A package of programs is listed as .x86_64-linux, and stands for that of this
architecture.
Documentation and sources are left out. The package lists are checked against
TeX Live's signature, and every package against its checksum in those lists.
"""
import concurrent.futures
import hashlib
import lzma
import os
import platform
import re
import shutil
import subprocess
import sys

LISTED_ARCH = "x86_64-linux"
ARCH = f"{platform.machine()}-linux"
# Servers with the last packages of a year, faster than that of the snapshots.
# TEXLIVE_MIRROR comes first. It is only a place to download from: tlnet.txt says
# which packages
MIRRORS = (os.environ.get("TEXLIVE_MIRROR", ""),
           "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/{year}/tlnet-final",
           "https://mirrors.mit.edu/CTAN/systems/texlive/tlnet")


def snapshot(date):
    return f"https://texlive.info/tlnet-archive/{date}/tlnet"


def curl(*args):
    subprocess.run(["curl", "-fsS", "--retry", "8", "--retry-all-errors",
                    "--connect-timeout", "30", *args], check=True)


def verified(url, path):
    """Downloads a file that has a signed .sha512 beside it"""
    for suffix in (".sha512", ".sha512.asc"):
        curl("-o", path + suffix, url + suffix)
    subprocess.run(["gpg", "--batch", "--verify", path + ".sha512.asc", path + ".sha512"], check=True)
    # Only the list is also there as .xz, a tenth of the size
    if url.endswith(".tlpdb"):
        curl("-o", path + ".xz", url + ".xz")
        with lzma.open(path + ".xz") as packed, open(path, "wb") as out:
            out.write(packed.read())
        os.remove(path + ".xz")
    else:
        curl("-o", path, url)
    with open(path + ".sha512") as file:
        expected = file.read().split()[0]
    if sha512(path) != expected:
        sys.exit(f"{url} does not match its checksum")
    os.remove(path + ".sha512")
    os.remove(path + ".sha512.asc")


def sha512(path):
    with open(path, "rb") as file:
        return hashlib.file_digest(file, "sha512").hexdigest()


def entries(path):
    with open(path, encoding="utf-8") as file:
        text = file.read()
    os.remove(path)
    return {entry.split("\n", 1)[0].removeprefix("name "): entry for entry in text.strip().split("\n\n")}


def package_list(date, folder):
    path = os.path.join(folder, "texlive.tlpdb")
    verified(f"{snapshot(date)}/tlpkg/texlive.tlpdb", path)
    return entries(path)


def mirror_checksums(year, folder):
    """The checksums of the packages on a mirror, and the mirror"""
    path = os.path.join(folder, "mirror.tlpdb")
    for mirror in filter(None, MIRRORS):
        mirror = mirror.format(year=year).rstrip("/")
        try:
            subprocess.run(["curl", "-fsS", "--retry", "3", "-o", path, f"{mirror}/tlpkg/texlive.tlpdb"], check=True)
        except subprocess.CalledProcessError:
            continue
        packages = entries(path)
        if f"depend release/{year}" in packages["00texlive.config"]:
            return {name: field(entry, "containerchecksum") for name, entry in packages.items()}, mirror
    return {}, None


def field(entry, name):
    match = re.search(rf"^{name} (.+)$", entry, re.M)
    return match and match[1]


def main():
    config, folder, cache = sys.argv[1:]
    with open(config) as file:
        lines = [line.split() for line in file if line.strip() and not line.startswith("#")]
    date = lines[0][0]
    os.makedirs(f"{folder}/tlpkg", exist_ok=True)
    os.makedirs(f"{folder}/archive", exist_ok=True)

    packages = package_list(date, folder)
    dates = dict.fromkeys(packages, date)
    later = {}
    for name, day, revision in lines[1:]:
        if day not in later:
            later[day] = package_list(day, folder)
        if field(later[day][name], "revision") != revision:
            sys.exit(f"{name} is not at revision {revision} on {day}")
        if name.endswith(LISTED_ARCH):
            name = name.removesuffix(LISTED_ARCH) + ARCH
        if name in later[day]:
            packages[name] = later[day][name]
            dates[name] = day

    with open(f"{folder}/tlpkg/texlive.tlpdb", "w", encoding="utf-8") as file:
        file.write("\n\n".join(packages.values()) + "\n\n")
    # tlmgr does not read a list without this file
    with open(f"{folder}/tlpkg/texlive.tlpdb.sha512", "w") as file:
        file.write(sha512(f"{folder}/tlpkg/texlive.tlpdb") + "  texlive.tlpdb\n")
    with open(f"{folder}/repository", "w") as file:
        file.write(snapshot(date) + "\n")

    wanted = {}
    for name, entry in packages.items():
        arch = re.search(r"\.([a-z0-9_]+-[a-z0-9]+|win32|windows)$", name)
        checksum = field(entry, "containerchecksum")
        if checksum and (arch is None or arch[1] == ARCH):
            wanted[name] = checksum
    # Before 2024 there is no biber for arm64: install-biber.sh builds it
    if f"biber.{ARCH}" not in packages:
        wanted["biber.source"] = field(packages["biber"], "srccontainerchecksum")
        dates["biber.source"] = dates["biber"]

    def share(connections, names, server):
        with concurrent.futures.ThreadPoolExecutor(connections) as pool:
            parts = [names[i:i + 50] for i in range(0, len(names), 50)]
            return sum(pool.map(lambda part: download(part, server), parts), [])

    def download(names, server):
        """Downloads those of the packages that the cache lacks, and checks them"""
        def missing():
            return [name for name in names if not os.path.exists(f"{cache}/{wanted[name]}")]

        for _ in range(4):
            names = missing()
            if not names:
                break
            subprocess.run(["curl", "-fsS", "--retry", "5", "--retry-all-errors", "--connect-timeout", "20",
                            "--speed-time", "30", "--speed-limit", "1000",
                            *(arg for name in names for arg in
                              ("-o", f"{cache}/{name}.part",
                               f"{server(name)}/archive/{name}.tar.xz"))])
            for name in names:
                part = f"{cache}/{name}.part"
                if os.path.exists(part) and sha512(part) == wanted[name]:
                    os.replace(part, f"{cache}/{wanted[name]}")
        return missing()

    year = re.search(r"^depend release/(\d+)", packages["00texlive.config"], re.M)[1]
    checksums, mirror = mirror_checksums(year, folder)
    same = [name for name in wanted if checksums.get(name) == wanted[name]]
    failed = share(8, same, lambda name: mirror)
    # This server refuses many connections at once
    failed = share(4, [name for name in wanted if name not in same or name in failed],
                   lambda name: snapshot(dates[name]))
    if failed:
        sys.exit("Cannot download " + " ".join(sorted(failed)))
    for name, checksum in wanted.items():
        shutil.copyfile(f"{cache}/{checksum}", f"{folder}/archive/{name}.tar.xz")
    print(f"{len(wanted)} packages of {date}, {len(lines) - 1} updated after it, {len(same)} from {mirror}")

    verified(f"{snapshot(date)}/install-tl-unx.tar.gz", f"{folder}/install-tl.tar.gz")
    os.mkdir(f"{folder}/install-tl")
    subprocess.run(["tar", "-xzf", f"{folder}/install-tl.tar.gz", "-C", f"{folder}/install-tl",
                    "--strip-components=1"], check=True)
    os.remove(f"{folder}/install-tl.tar.gz")


main()
