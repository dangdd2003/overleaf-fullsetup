import fs from 'node:fs'
import Path from 'node:path'
import { promiseMapWithLimit } from '@overleaf/promise-utils'

// The code of a document can write to its compile folder. It can put a symlink
// to another project or to a file of this server there, or a FIFO, on which an
// open waits for ever. A look before the use is not enough: a process of the
// document can pose as a saved page and so outlive its compile, and swap files
// while we work. So each folder is opened from the one above it, never through a
// symlink, and what is in it is used through the open folder.
//
// Hard links are no danger: the kernel makes none from one mount to another, and
// the compile folder is a mount of its own in the container.

const {
  O_RDONLY,
  O_WRONLY,
  O_CREAT,
  O_TRUNC,
  O_DIRECTORY,
  O_NOFOLLOW,
  O_NONBLOCK,
} = fs.constants

const MAX_ATTEMPTS = 3
const MAX_DEPTH = 1000 // of folders, which are open at the same time
const MAX_OPEN_FILES = 50 // of one folder

const toPath = handle => `/proc/self/fd/${handle.fd}`

/** The folder can be a mount or made by us, but not a symlink. */
function openFolder(path) {
  return fs.promises.open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
}

async function openOrMakeFolder(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openFolder(path)
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) throw err
      if (err.code === 'ENOTDIR' || err.code === 'ELOOP') await unlink(path)
      else if (err.code !== 'ENOENT') throw err
    }
    try {
      await fs.promises.mkdir(path)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
  }
}

/** Removes what is in the way, unless it is gone or became a folder. */
async function unlink(path) {
  try {
    await fs.promises.unlink(path)
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'EISDIR') throw err
  }
}

async function openPlainFile(path, flags) {
  const handle = await fs.promises.open(path, flags | O_NOFOLLOW | O_NONBLOCK)
  try {
    if ((await handle.stat()).isFile()) return handle
  } catch (err) {
    await handle.close()
    throw err
  }
  await handle.close()
  throw Object.assign(new Error('not a plain file'), { code: 'ENOTFILE' })
}

/** Opens a file to replace its content. Fails when it is a folder. */
async function openTarget(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openPlainFile(path, O_WRONLY | O_CREAT | O_TRUNC)
    } catch (err) {
      // a symlink, or a FIFO without and with a reader
      const isInTheWay = ['ELOOP', 'ENXIO', 'ENOTFILE'].includes(err.code)
      if (!isInTheWay || attempt === MAX_ATTEMPTS) throw err
      await unlink(path)
    }
  }
}

/**
 * Calls `fn` with a path to use in place of `path` in `folder`, until `fn` is
 * done. It is only valid in this process. All but its last part is safe: `fn`
 * must not follow a symlink there. With `create`, the folders that lead to it
 * are made, in place of what is not a folder.
 *
 * @template T
 * @param {string} folder
 * @param {string} path
 * @param {(path: string) => Promise<T>} fn
 * @param {{ create?: boolean }} [options]
 * @return {Promise<T>}
 */
export async function within(folder, path, fn, { create = false } = {}) {
  const parts = Path.normalize(path)
    .split('/')
    .filter(part => part !== '')
  const name = parts.pop()
  if (!name || name === '.' || name === '..' || parts.includes('..')) {
    throw new Error('path is outside of the folder')
  }
  const open = create ? openOrMakeFolder : openFolder
  let handle = await openFolder(folder)
  try {
    for (const part of parts) {
      const next = await open(`${toPath(handle)}/${part}`)
      const last = handle
      handle = next
      await last.close()
    }
    return await fn(`${toPath(handle)}/${name}`)
  } finally {
    await handle.close()
  }
}

/** Writes a file in a folder, in place of what is there. */
export async function writeFile(folder, path, content) {
  await within(
    folder,
    path,
    async file => {
      const handle = await openTarget(file)
      try {
        await handle.writeFile(content)
      } finally {
        await handle.close()
      }
    },
    { create: true }
  )
}

/** Copies a plain file. Both paths are trusted, or from `within`. */
export async function copyFile(from, to) {
  // first, so that nothing changes when it is not there
  const source = await openPlainFile(from, O_RDONLY)
  try {
    const target = await openTarget(to)
    try {
      await fs.promises.copyFile(toPath(source), toPath(target))
    } catch (err) {
      await unlink(to)
      throw err
    } finally {
      await target.close()
    }
  } finally {
    await source.close()
  }
}

/** Reads a plain file, never through a symlink. Larger files lose the middle. */
export async function readUntrusted(path, maxBytes, cut = false) {
  const handle = await openPlainFile(path, O_RDONLY)
  try {
    const { size } = await handle.stat()
    if (size > maxBytes && !cut) throw new Error('file is too large')
    const read = async (length, position) => {
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(length),
        0,
        length,
        position
      )
      return buffer.subarray(0, bytesRead)
    }
    if (size <= maxBytes) return await read(size, 0)
    return Buffer.concat([
      await read(maxBytes / 2, 0),
      Buffer.from('\n[... output omitted ...]\n'),
      await read(maxBytes / 2, size - maxBytes / 2),
    ])
  } finally {
    await handle.close()
  }
}

/**
 * Lets the user of a container write to all that is in a folder. What we cannot
 * change stays as it is.
 */
export async function makeWritable(folder, depth = 0) {
  const handle = await openFolder(folder)
  try {
    if (((await handle.stat()).mode & 0o777) !== 0o777) {
      await handle.chmod(0o777)
    }
    const dirents = await fs.promises.readdir(toPath(handle), {
      withFileTypes: true,
    })
    const toUsePath = dirent => `${toPath(handle)}/${dirent.name}`
    await promiseMapWithLimit(
      MAX_OPEN_FILES,
      dirents.filter(dirent => dirent.isFile()),
      dirent => makeFileWritable(toUsePath(dirent)).catch(() => {})
    )
    if (depth === MAX_DEPTH) return
    // not all at once, as each one is open meanwhile
    for (const dirent of dirents.filter(dirent => dirent.isDirectory())) {
      await makeWritable(toUsePath(dirent), depth + 1).catch(() => {})
    }
  } finally {
    await handle.close()
  }
}

async function makeFileWritable(path) {
  // most files are, so do not open them all
  const { mode } = await fs.promises.lstat(path)
  if ((mode & 0o777) === 0o666) return
  const handle = await openPlainFile(path, O_RDONLY)
  try {
    await handle.chmod(0o666)
  } finally {
    await handle.close()
  }
}

/**
 * Calls `visit` for all that is in a folder and its subfolders, one after the
 * other, and for a subfolder after its contents. As in `within`, the third
 * argument is the path to use.
 *
 * @param {string} folder
 * @param {(path: string, dirent: fs.Dirent, usePath: string) => any} visit
 */
export async function walk(folder, visit) {
  const walkFolder = async (openPath, parent, depth) => {
    if (depth > MAX_DEPTH) throw new Error('too many nested folders')
    const handle = await openFolder(openPath)
    try {
      const dirents = await fs.promises.readdir(toPath(handle), {
        withFileTypes: true,
      })
      for (const dirent of dirents) {
        const path = Path.join(parent, dirent.name)
        const usePath = `${toPath(handle)}/${dirent.name}`
        if (dirent.isDirectory()) await walkFolder(usePath, path, depth + 1)
        await visit(path, dirent, usePath)
      }
    } finally {
      await handle.close()
    }
  }
  await walkFolder(folder, '', 0)
}
