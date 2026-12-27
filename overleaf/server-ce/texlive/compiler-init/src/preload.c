/*
 * compiler-init.so: preloaded into a stock TeX engine.
 *
 * The TeX wrapper (see supervisor.c) probes for /dev/null/compiler-init/<pages>
 * at the start of the document and after each page. That file never exists, so
 * TeX just carries on. The probe is the checkpoint: here the process may fork a paused
 * copy of itself (a "saved page"), which the supervisor can wake later.
 *
 * The first run writes to the project directory exactly like the stock engine.
 * A woken copy writes to its own scratch directory instead, so an unfinished
 * run never touches the project, and never touches the files of other copies.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define PROBE "/dev/null/compiler-init/"
#define KEEP_MAX (8 << 20) /* larger files are compared as a whole */
#define MSG_MAX 65536

/* A project file this run has read, and how much of it. */
struct dep {
  char *rel;
  struct stat st;
  int racy;       /* changed just before it was read: do not trust its times */
  char *data;     /* content, while a stream on it is open */
  uint64_t hash;  /* of the first `need` bytes, once data is gone */
  off_t need;     /* bytes read so far */
  int whole;      /* the size matters too */
};
/* A project file this run has written. */
struct out {
  char *rel;
  int fd;    /* read only, keeps the inode alive */
  off_t len; /* at the checkpoint */
  off_t shared; /* saved pages use this inode up to here */
};
/* An open stream (f != NULL) or plain file descriptor. */
struct stream {
  FILE *f;
  int fd;
  int dep, out; /* index, or -1 */
  int writes;
  off_t max; /* highest position before a seek */
  int eof;
  off_t pos; /* at the checkpoint */
};
/* A project file that was looked at but never opened. */
struct seen {
  char *rel;
  uint32_t h;
  int exists;
  int folded; /* a name that differs only in case exists */
  struct stat st;
  int racy;
  uint64_t hash; /* the times change when the project is written again */
};
struct listed { /* a project directory that Lua code may have listed */
  char *path;
  uint64_t names;
};
struct edit {
  char *rel;
  off_t off;
};

#define VEC(T, name)                                                           \
  static struct T *name;                                                       \
  static int n_##name, cap_##name;                                             \
  static struct T *add_##name(void) {                                          \
    if (n_##name == cap_##name) {                                              \
      cap_##name = cap_##name ? cap_##name * 2 : 64;                           \
      name = realloc(name, cap_##name * sizeof *name);                         \
      if (!name) abort();                                                      \
    }                                                                          \
    memset(&name[n_##name], 0, sizeof *name);                                  \
    return &name[n_##name++];                                                  \
  }
VEC(dep, deps)
VEC(out, outs)
VEC(stream, streams)
VEC(seen, seens)
VEC(listed, listeds)
VEC(edit, edits)

static int active;        /* checkpoints are possible */
static int sock = -1;     /* to the supervisor */
static char kind = 'E';   /* E first run, R woken run, T page twin */
static int last_ck = -1;
static int lua;
static char inherited[200]; /* descriptors the engine was started with */
static char root[PATH_MAX], sockpath[108], *scratch;

#define REAL(ret, name, ...)                                                   \
  static ret (*real_##name)(__VA_ARGS__);                                      \
  __attribute__((constructor(101))) static void init_##name(void) {            \
    real_##name = dlsym(RTLD_NEXT, #name);                                     \
  }
REAL(FILE *, fopen, const char *, const char *)
REAL(FILE *, freopen, const char *, const char *, FILE *)
REAL(FILE *, fdopen, int, const char *)
REAL(int, fclose, FILE *)
REAL(int, fseek, FILE *, long, int)
REAL(int, fseeko, FILE *, off_t, int)
REAL(void, rewind, FILE *)
REAL(int, open, const char *, int, ...)
REAL(int, close, int)
REAL(int, access, const char *, int)
REAL(int, rename, const char *, const char *)
REAL(int, remove, const char *)
REAL(int, unlink, const char *)
REAL(FILE *, popen, const char *, const char *)
REAL(int, system, const char *)
REAL(int, execv, const char *, char *const *)
REAL(int, execvp, const char *, char *const *)
REAL(DIR *, opendir, const char *)
REAL(int, execve, const char *, char *const *, char *const *)
REAL(int, stat, const char *, void *)
REAL(int, stat64, const char *, void *)
REAL(int, lstat, const char *, void *)
REAL(int, lstat64, const char *, void *)
REAL(int, __xstat, int, const char *, void *)
REAL(int, __xstat64, int, const char *, void *)
REAL(int, __lxstat, int, const char *, void *)
REAL(int, __lxstat64, int, const char *, void *)

/* ---- talking to the supervisor ---- */

static int say(const char *fmt, ...) {
  char b[PATH_MAX + 64];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(b, sizeof b, fmt, ap);
  va_end(ap);
  if (n >= (int)sizeof b) return -1;
  return send(sock, b, n, MSG_NOSIGNAL) == n ? 0 : -1;
}

static int hear(char *b, int size) {
  ssize_t n;
  do n = recv(sock, b, size - 1, 0);
  while (n < 0 && errno == EINTR);
  if (n <= 0) return -1;
  b[n] = 0;
  return n;
}

static int dial(void) {
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  strcpy(a.sun_path, sockpath);
  int s = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
  if (s < 0 || connect(s, (struct sockaddr *)&a, sizeof a) < 0) return -1;
  /* keep clear of the low numbers the engine expects to get */
  sock = fcntl(s, F_DUPFD_CLOEXEC, 200);
  real_close(s);
  return sock < 0 ? -1 : 0;
}

/* Something this library cannot replay. The first run goes on as stock TeX;
 * a woken copy ends, because its result could be wrong. */
static void give_up(const char *why) {
  if (!active) return;
  active = 0;
  say("N %s", why);
  if (kind != 'E') _exit(99);
}

/* ---- paths ---- */

/* Path relative to the project directory, or NULL when it is outside. */
static const char *rel_of(const char *path) {
  static char b[2 * PATH_MAX];
  char in[2 * PATH_MAX];
  size_t len = strlen(path);
  if (len >= PATH_MAX) return NULL;
  if (path[0] == '/') {
    strcpy(in, path);
  } else {
    if (!getcwd(in, PATH_MAX)) return NULL;
    strcat(in, "/");
    strcat(in, path);
  }
  char *o = b, *save, *p;
  *o = 0;
  for (p = strtok_r(in, "/", &save); p; p = strtok_r(NULL, "/", &save)) {
    if (!strcmp(p, ".")) continue;
    if (!strcmp(p, "..")) {
      while (o > b && *--o != '/') {}
      *o = 0;
      continue;
    }
    *o++ = '/';
    o = stpcpy(o, p);
  }
  size_t r = strlen(root);
  if (strncmp(b, root, r) || b[r] != '/') return NULL;
  return b + r + 1;
}

static int find_out(const char *rel) {
  for (int i = n_outs - 1; i >= 0; i--)
    if (outs[i].rel && !strcmp(outs[i].rel, rel)) return i;
  return -1;
}

static void project_path(char *b, const char *rel) {
  snprintf(b, PATH_MAX, "%s/%s", root, rel);
}

static void scratch_path(char *b, const char *rel) {
  snprintf(b, PATH_MAX, "%s/%s", scratch, rel);
}

/* Where a path leads for this process: its own output, or the project. */
static const char *mapped(const char *path, const char *rel, char *b) {
  if (!scratch || !rel || find_out(rel) < 0) return path;
  scratch_path(b, rel);
  return b;
}

static void make_parents(char *path) {
  for (char *p = path + strlen(scratch) + 1; (p = strchr(p, '/')); p++) {
    *p = 0;
    mkdir(path, 0777);
    *p = '/';
  }
}

/* ---- what was read ---- */

static uint64_t mix(uint64_t h, const char *p, size_t n) {
  for (; n >= 8; p += 8, n -= 8) {
    uint64_t w;
    memcpy(&w, p, 8);
    h = (h ^ w) * 0x9E3779B97F4A7C15u;
    h ^= h >> 29;
  }
  while (n--) h = (h ^ (unsigned char)*p++) * 0x100000001B3u;
  return h ^ (h >> 32);
}

/* Hash of the first n bytes. Chunks are a multiple of 8, so that hashing in
 * one go and hashing in chunks agree. */
static int hash_fd(int fd, off_t n, uint64_t *out) {
  char b[65536];
  uint64_t h = 1;
  off_t at = 0;
  while (at < n) {
    size_t want = n - at < (off_t)sizeof b ? n - at : (off_t)sizeof b, got = 0;
    while (got < want) {
      ssize_t r = pread(fd, b + got, want - got, at + got);
      if (r <= 0) return -1;
      got += r;
    }
    h = mix(h, b, got);
    at += got;
  }
  *out = h;
  return 0;
}

static uint64_t hash_mem(const char *p, off_t n) {
  uint64_t h = 1;
  for (off_t at = 0; at < n; at += 65536)
    h = mix(h, p + at, n - at < 65536 ? n - at : 65536);
  return h;
}

static int same_file(const struct stat *a, const struct stat *b) {
  return a->st_ino == b->st_ino && a->st_dev == b->st_dev &&
         a->st_size == b->st_size &&
         a->st_mtim.tv_sec == b->st_mtim.tv_sec &&
         a->st_mtim.tv_nsec == b->st_mtim.tv_nsec &&
         a->st_ctim.tv_sec == b->st_ctim.tv_sec &&
         a->st_ctim.tv_nsec == b->st_ctim.tv_nsec;
}

static int recent(const struct stat *st) {
  struct timespec now;
  clock_gettime(CLOCK_REALTIME, &now);
  int64_t d = (int64_t)(now.tv_sec - st->st_ctim.tv_sec) * 1000000000 +
              now.tv_nsec - st->st_ctim.tv_nsec;
  return d < 50000000;
}

static int load(struct dep *d, int fd) {
  if (d->st.st_size > KEEP_MAX) {
    d->whole = 1;
    d->need = d->st.st_size;
    return hash_fd(fd, d->need, &d->hash);
  }
  d->data = malloc(d->st.st_size + 1);
  off_t got = 0;
  while (got < d->st.st_size) {
    ssize_t r = pread(fd, d->data + got, d->st.st_size - got, got);
    if (r <= 0) return -1;
    got += r;
  }
  return 0;
}

static int add_dep(const char *rel, int fd) {
  struct stat st;
  if (fstat(fd, &st) || !S_ISREG(st.st_mode)) return -1;
  for (int i = 0; i < n_deps; i++) {
    struct dep *d = &deps[i];
    if (strcmp(d->rel, rel) || !same_file(&d->st, &st)) continue;
    if (!d->data && d->st.st_size <= KEEP_MAX && load(d, fd)) break;
    return i;
  }
  struct dep *d = add_deps();
  d->rel = strdup(rel);
  d->st = st;
  d->racy = recent(&st);
  if (load(d, fd)) give_up("could not read a project file");
  if (kind != 'T') say("O %s", rel);
  return n_deps - 1;
}

static void note_seen(const char *rel, int exists, const struct stat *st) {
  uint32_t h = 5381;
  for (const char *p = rel; *p; p++) h = h * 33 + (unsigned char)*p;
  for (int i = 0; i < n_seens; i++)
    if (seens[i].h == h && seens[i].exists == exists &&
        !strcmp(seens[i].rel, rel))
      return;
  struct seen *s = add_seens();
  s->rel = strdup(rel);
  s->h = h;
  s->exists = exists;
  if (!st) return;
  char p[PATH_MAX];
  s->st = *st;
  s->racy = recent(st);
  project_path(p, rel);
  int fd = real_open(p, O_RDONLY | O_CLOEXEC);
  if (fd < 0 || hash_fd(fd, st->st_size, &s->hash)) s->st.st_size = -1;
  if (fd >= 0) real_close(fd);
}

static int seen_ok(struct seen *s, const char *p) {
  struct stat st;
  uint64_t h;
  int fd = real_open(p, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return 0;
  int ok = !fstat(fd, &st) && st.st_size == s->st.st_size &&
           ((!s->racy && same_file(&s->st, &st)) ||
            (!hash_fd(fd, st.st_size, &h) && h == s->hash));
  real_close(fd);
  return ok;
}

/* How far has this stream been read? */
static void account(struct stream *s) {
  if (s->dep < 0) return;
  struct dep *d = &deps[s->dep];
  if (!s->f) { /* plain descriptors are not followed: count the whole file */
    d->need = d->st.st_size;
    d->whole = 1;
    return;
  }
  off_t pos = ftello(s->f);
  if (feof(s->f)) s->eof = 1;
  if (pos > s->max) s->max = pos;
  /* after a CR the engine peeks at the next byte */
  if (d->data && s->max > 0 && s->max < d->st.st_size &&
      d->data[s->max - 1] == '\r')
    s->max++;
  if (s->max > d->need)
    d->need = s->max < d->st.st_size ? s->max : d->st.st_size;
  if (s->eof) d->whole = 1;
}

static int dep_ok(struct dep *d) {
  char p[PATH_MAX];
  struct stat st;
  project_path(p, d->rel);
  int fd = real_open(p, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return 0;
  int ok = 0;
  if (fstat(fd, &st)) goto done;
  if (!d->racy && same_file(&d->st, &st)) {
    ok = 1;
    goto done;
  }
  if (st.st_size < d->need || (d->whole && st.st_size != d->st.st_size))
    goto done;
  uint64_t h, want = d->data ? hash_mem(d->data, d->need) : d->hash;
  ok = !hash_fd(fd, d->need, &h) && h == want;
done:
  real_close(fd);
  return ok;
}

/* The TeX library also looks for names that differ only in case. */
static int folds_ok(int check) {
  char p[PATH_MAX], q[PATH_MAX];
  char *done = calloc(n_seens + 1, 1);
  int ok = 1;
  for (int i = 0; i < n_seens; i++) {
    if (seens[i].exists || done[i]) continue;
    const char *base = strrchr(seens[i].rel, '/');
    int dlen = base ? base + 1 - seens[i].rel : 0, count = 0;
    int *same = malloc(n_seens * sizeof *same);
    for (int j = i; j < n_seens; j++)
      if (!seens[j].exists && !strncmp(seens[j].rel, seens[i].rel, dlen) &&
          !strchr(seens[j].rel + dlen, '/')) {
        done[j] = 1;
        same[count++] = j;
      }
    char *found = calloc(count, 1);
    snprintf(q, sizeof q, "%.*s", dlen, seens[i].rel);
    project_path(p, q);
    DIR *d = real_opendir(p);
    for (struct dirent *e; d && (e = readdir(d));)
      for (int k = 0; k < count; k++) {
        const char *name = seens[same[k]].rel + dlen;
        if (!strcasecmp(e->d_name, name) && strcmp(e->d_name, name)) found[k] = 1;
      }
    if (d) closedir(d);
    for (int k = 0; k < count; k++) {
      if (check && seens[same[k]].folded != found[k]) ok = 0;
      seens[same[k]].folded = found[k];
    }
    free(found);
    free(same);
  }
  free(done);
  return ok;
}

/* Digest of the names in a directory, without what TeX itself writes. */
static uint64_t names_in(const char *path) {
  uint64_t sum = 0;
  DIR *d = real_opendir(path);
  for (struct dirent *e; d && (e = readdir(d));) {
    size_t n = strlen(e->d_name);
    if (!strncmp(e->d_name, "output.", 7) ||
        (n > 4 && !strcmp(e->d_name + n - 4, ".aux")) ||
        !strcmp(e->d_name, ".project-sync-state"))
      continue;
    sum += mix(7, e->d_name, n);
  }
  if (d) closedir(d);
  return sum;
}

/* Would a fresh run on the project as it is now get to this same point? */
static const char *still_valid(void) {
  char p[PATH_MAX];
  for (int i = 0; i < n_deps; i++)
    if (!dep_ok(&deps[i])) return deps[i].rel;
  for (int i = 0; i < n_seens; i++) {
    struct seen *s = &seens[i];
    project_path(p, s->rel);
    if (!s->exists) {
      if (!real_access(p, F_OK)) return s->rel;
      continue;
    }
    int read = 0;
    for (int j = 0; j < n_deps && !read; j++)
      read = !strcmp(deps[j].rel, s->rel);
    if (!read && !seen_ok(s, p))
      return s->rel;
  }
  for (int i = 0; i < n_listeds; i++)
    if (names_in(listeds[i].path) != listeds[i].names) return "file list";
  return folds_ok(1) ? NULL : "file names";
}

/* Has this run read past one of the places that were edited? */
static int read_an_edit(void) {
  for (int e = 0; e < n_edits; e++)
    for (int i = 0; i < n_deps; i++)
      if (!strcmp(deps[i].rel, edits[e].rel) &&
          (deps[i].need > edits[e].off || deps[i].whole))
        return 1;
  return 0;
}

/* ---- streams ---- */

static struct stream *stream_of(FILE *f, int fd) {
  for (int i = n_streams - 1; i >= 0; i--)
    if (f ? streams[i].f == f : (!streams[i].f && streams[i].fd == fd))
      return &streams[i];
  return NULL;
}

static void track(FILE *f, int fd, int dep, int out, int writes) {
  struct stream *s = add_streams();
  s->f = f;
  s->fd = fd;
  s->dep = dep;
  s->out = out;
  s->writes = writes;
}

static void untrack(struct stream *s) {
  if (active) account(s);
  int d = s->dep;
  *s = streams[--n_streams];
  if (d < 0 || !deps[d].data) return;
  for (int i = 0; i < n_streams; i++)
    if (streams[i].dep == d) return;
  deps[d].hash = hash_mem(deps[d].data, deps[d].need);
  free(deps[d].data);
  deps[d].data = NULL;
}

/* Prepare writing a project file. Returns the path to really open. */
static const char *begin_write(const char *path, const char *rel, char *b) {
  struct stat st;
  if (scratch) {
    scratch_path(b, rel);
    make_parents(b);
    path = b;
  }
  /* A new inode, so that saved pages keep the old content. */
  if (!fstatat(AT_FDCWD, path, &st, AT_SYMLINK_NOFOLLOW)) {
    if (!S_ISREG(st.st_mode))
      give_up("writes to something that is not a plain file");
    else
      real_unlink(path);
  }
  return path;
}

static int end_write(const char *path, const char *rel) {
  int old = find_out(rel);
  if (kind != 'T') say("W %s", rel);
  for (int i = 0; i < n_streams; i++) {
    if (old >= 0 && streams[i].out == old)
      give_up("rewrites a file that is still open");
    /* An old version is still being read: it now has to match as a whole. */
    if (streams[i].dep >= 0 && !strcmp(deps[streams[i].dep].rel, rel)) {
      deps[streams[i].dep].whole = 1;
      deps[streams[i].dep].need = deps[streams[i].dep].st.st_size;
    }
  }
  int fd = real_open(path, O_RDONLY | O_CLOEXEC);
  int kept = fcntl(fd, F_DUPFD_CLOEXEC, 200);
  if (fd >= 0) real_close(fd);
  if (kept < 0) {
    give_up("too many output files");
    return -1;
  }
  if (old >= 0) {
    real_close(outs[old].fd);
    outs[old].fd = kept;
    outs[old].shared = 0;
    return old;
  }
  struct out *o = add_outs();
  o->rel = strdup(rel);
  o->fd = kept;
  return n_outs - 1;
}

/* ---- checkpoints ---- */

static int copy_out(int from, off_t len, const char *to) {
  int fd = real_open(to, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
  if (fd < 0) return -1;
  static char b[1 << 18];
  for (off_t at = 0; at < len;) {
    ssize_t r = pread(from, b, len - at < (off_t)sizeof b ? len - at
                                                          : (off_t)sizeof b, at);
    if (r <= 0 || pwrite(fd, b, r, at) != r) {
      real_close(fd);
      return -1;
    }
    at += r;
  }
  real_close(fd);
  return 0;
}

/* Give this process its own copy of every open file. Offsets are shared
 * between forked processes, so only the saved positions are used. */
static int own_files(void) {
  char p[PATH_MAX];
  int nul = real_open("/dev/null", O_RDWR | O_CLOEXEC);
  if (nul < 0) return -1;
  for (int i = 0; i < n_outs; i++) {
    struct out *o = &outs[i];
    if (!o->rel) continue;
    scratch_path(p, o->rel);
    make_parents(p);
    if (copy_out(o->fd, o->len, p)) return -1;
    int fd = real_open(p, O_RDONLY | O_CLOEXEC);
    if (fd < 0 || dup3(fd, o->fd, O_CLOEXEC) < 0) return -1;
    o->shared = 0;
    real_close(fd);
  }
  for (int i = 0; i < n_streams; i++) {
    struct stream *s = &streams[i];
    int fd = s->f ? fileno(s->f) : s->fd;
    if (s->out >= 0)
      scratch_path(p, outs[s->out].rel);
    else if (s->dep >= 0 && find_out(deps[s->dep].rel) < 0)
      project_path(p, deps[s->dep].rel);
    else
      snprintf(p, sizeof p, "/proc/self/fd/%d", fd);
    int own = real_open(p, (s->writes ? O_RDWR : O_RDONLY) | O_CLOEXEC);
    if (own < 0) return -1;
    if (!s->f) {
      if (lseek(own, s->pos, SEEK_SET) != s->pos || dup2(own, fd) < 0)
        return -1;
    } else {
      /* Closing a stream moves the shared offset: let it move this one. */
      if (dup2(nul, fd) < 0) return -1;
      snprintf(p, sizeof p, "/proc/self/fd/%d", own);
      if (real_freopen(p, s->writes ? "r+" : "r", s->f) != s->f) return -1;
      if (real_fseeko(s->f, s->pos, SEEK_SET)) return -1;
      if (s->dep >= 0) { /* take in the file as it is now */
        struct dep *d = &deps[s->dep];
        struct stat st;
        if (fstat(own, &st)) return -1;
        if (!same_file(&d->st, &st)) {
          off_t need = d->need;
          int whole = d->whole;
          free(d->data);
          d->data = NULL;
          d->st = st;
          d->racy = recent(&st);
          if (load(d, own)) return -1;
          if (need > d->need) d->need = need;
          d->whole |= whole;
        }
      }
    }
    real_close(own);
  }
  real_close(nul);
  return 0;
}

/* Child of this process, but adopted by the supervisor. 1 in the new process. */
static int detach(void) {
  pid_t p = fork();
  if (p < 0) return -1;
  if (!p) {
    p = fork();
    if (p) _exit(p < 0);
    setsid();
    return 1;
  }
  int st;
  while (waitpid(p, &st, 0) < 0 && errno == EINTR) {}
  return st ? -1 : 0;
}

static void read_edits(char *p) {
  n_edits = 0;
  char *line, *save;
  for (line = strtok_r(p, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
    char *tab = strchr(line, '\t');
    if (!tab) continue;
    struct edit *e = add_edits();
    e->off = strtoll(line, NULL, 10);
    e->rel = strdup(tab + 1);
  }
}

/* A saved page. Returns only in a new process that runs on from here. */
static void sleep_here(const char *why) {
  static char b[MSG_MAX];
  folds_ok(0);
  if (say("S %d %s", last_ck, why)) _exit(0);
  for (;;) {
    if (hear(b, sizeof b) < 0) _exit(0);
    if (b[0] == 'V') {
      const char *bad = still_valid();
      if (bad) say("v 0 %s", bad);
      else say("v 1");
      continue;
    }
    /* R <dir>\n<edits> or T <dir>\n */
    if (detach() != 1) continue;
    kind = b[0];
    real_close(sock);
    if (dial()) _exit(99);
    char *nl = strchr(b, '\n');
    *nl = 0;
    scratch = strdup(b + 2);
    say("%c %s", kind, scratch);
    read_edits(nl + 1);
    if (own_files()) give_up("could not reopen the files of a saved page");
    return;
  }
}

/* Reasons why this moment cannot be saved. */
static const char *find_unknown_files(void) {
  static char t[PATH_MAX];
  char p[64];
  struct stat st;
  for (int fd = 3; fd < 200; fd++) {
    int fl = fcntl(fd, F_GETFL);
    if (fl < 0) continue;
    int known = inherited[fd];
    for (int i = 0; i < n_streams && !known; i++)
      known = (streams[i].f ? fileno(streams[i].f) : streams[i].fd) == fd;
    if (known || fstat(fd, &st) || !S_ISREG(st.st_mode)) continue;
    if ((fl & O_ACCMODE) != O_RDONLY) {
      snprintf(p, sizeof p, "/proc/self/fd/%d", fd);
      ssize_t n = readlink(p, t, sizeof t - 1);
      t[n < 0 ? 0 : n] = 0;
      return t;
    }
    track(NULL, fd, -1, -1, 0);
  }
  return NULL;
}

static void checkpoint(int n) {
  char b[16];
  last_ck = n;
  for (int i = 0; i < n_streams; i++) account(&streams[i]);
  if (say("C %d %d", n, read_an_edit()) || hear(b, sizeof b) < 0) {
    active = 0; /* the supervisor is gone */
    if (kind != 'E') _exit(99);
    return;
  }
  if (b[0] == 'c') return;
  const char *unknown = find_unknown_files();
  if (unknown) {
    char why[200];
    snprintf(why, sizeof why, "a file is open for writing: %.150s", unknown);
    return give_up(why);
  }
  fflush(stdout);
  for (int i = 0; i < n_streams; i++) {
    struct stream *s = &streams[i];
    if (s->writes && s->out < 0) return give_up("writes outside the project");
    if (s->f && s->writes) fflush(s->f);
    s->pos = s->f ? ftello(s->f) : lseek(s->fd, 0, SEEK_CUR);
    if (s->pos < 0) return give_up("an open file has no position");
  }
  for (int i = 0; i < n_outs; i++) {
    struct stat st;
    if (fstat(outs[i].fd, &st)) return give_up("an output file is lost");
    outs[i].len = outs[i].shared = st.st_size;
  }
  if (b[0] == 't') return sleep_here(b + 1); /* stop here as a saved page */
  if (detach() != 1) return;
  int nul = real_open("/dev/null", O_RDWR);
  for (int i = 0; i < 3; i++) dup2(nul, i);
  if (nul > 2) real_close(nul);
  for (int fd = 3; fd < 200; fd++)
    if (inherited[fd]) {
      real_close(fd);
      inherited[fd] = 0;
    }
  real_close(sock);
  if (dial()) _exit(0);
  sleep_here(b + 1);
}

/* Handles the probe file. 1 when the path is one. */
static int probe(const char *path) {
  if (!path || path[0] != '/' || strncmp(path, PROBE, sizeof PROBE - 1))
    return 0;
  if (!strncmp(path + sizeof PROBE - 1, "old", 3)) {
    give_up("unsupported LaTeX: older than 2020-10-01");
    return 1;
  }
  int n = atoi(path + sizeof PROBE - 1);
  int e = errno;
  if (active && kind != 'T' && n > last_ck) checkpoint(n);
  errno = e;
  return 1;
}

__attribute__((constructor(102))) static void start(void) {
  const char *s = getenv("COMPILER_INIT_SOCK"), *r = getenv("COMPILER_INIT_ROOT");
  /* programs started by the engine must not load this library */
  unsetenv("LD_PRELOAD");
  unsetenv("COMPILER_INIT_SOCK");
  if (!s || !r || strlen(s) >= sizeof sockpath || strlen(r) >= sizeof root)
    return;
  strcpy(sockpath, s);
  strcpy(root, r);
  for (int fd = 3; fd < 200; fd++) inherited[fd] = fcntl(fd, F_GETFD) >= 0;
  if (dial() || say("E %s", program_invocation_short_name)) return;
  lua = strstr(program_invocation_short_name, "lua") != NULL;
  char b[8];
  active = hear(b, sizeof b) > 0;
}

/* Not reached by _exit or a signal: the engine got to its own end. */
__attribute__((destructor)) static void finish(void) {
  if (active && kind == 'R') say("X");
}

/* ---- the wrapped calls ---- */

#define EXPORT(name) __asm__(#name)

FILE *w_fopen(const char *, const char *) EXPORT(fopen);
FILE *w_fopen(const char *path, const char *mode) {
  if (probe(path)) {
    if (kind == 'T') return real_fopen("/dev/null", "r");
    errno = ENOENT;
    return NULL;
  }
  if (!active) return real_fopen(path, mode);
  char b[PATH_MAX], rel[PATH_MAX];
  const char *r = rel_of(path);
  if (r) r = strcpy(rel, r);
  int plus = strchr(mode, '+') != NULL;
  if (mode[0] == 'r' && !plus) {
    int o = r ? find_out(r) : -1;
    FILE *f = real_fopen(mapped(path, r, b), mode);
    if (!f) {
      if (r) note_seen(r, 0, NULL);
      return NULL;
    }
    int e = errno;
    track(f, -1, r && o < 0 ? add_dep(r, fileno(f)) : -1, o, 0);
    errno = e;
    return f;
  }
  if (!r) { /* caches and the like; only a problem if open at a checkpoint */
    FILE *f = real_fopen(path, mode);
    if (f && strcmp(path, "/dev/null")) track(f, -1, -1, -1, 1);
    return f;
  }
  if (mode[0] != 'w') {
    give_up("changes an existing file");
    return real_fopen(path, mode);
  }
  path = begin_write(path, r, b);
  FILE *f = real_fopen(path, mode);
  if (f && active) track(f, -1, -1, end_write(path, r), 1);
  return f;
}
FILE *w_fopen64(const char *, const char *) EXPORT(fopen64);
FILE *w_fopen64(const char *path, const char *mode) { return w_fopen(path, mode); }

FILE *w_freopen(const char *, const char *, FILE *) EXPORT(freopen);
FILE *w_freopen(const char *path, const char *mode, FILE *f) {
  if (!active) return real_freopen(path, mode, f);
  struct stream *s = stream_of(f, -1);
  if (!path || !s || s->writes || mode[0] != 'r' || strchr(mode, '+')) {
    give_up("reopens a stream");
    return real_freopen(path, mode, f);
  }
  /* Lua does this with compiled code */
  untrack(s);
  char b[PATH_MAX], rel[PATH_MAX];
  const char *r = rel_of(path);
  if (r) r = strcpy(rel, r);
  int o = r ? find_out(r) : -1;
  f = real_freopen(mapped(path, r, b), mode, f);
  if (f) track(f, -1, r && o < 0 ? add_dep(r, fileno(f)) : -1, o, 0);
  return f;
}
FILE *w_freopen64(const char *, const char *, FILE *) EXPORT(freopen64);
FILE *w_freopen64(const char *path, const char *mode, FILE *f) {
  return w_freopen(path, mode, f);
}

FILE *w_fdopen(int, const char *) EXPORT(fdopen);
FILE *w_fdopen(int fd, const char *mode) {
  FILE *f = real_fdopen(fd, mode);
  struct stream *s = active && f ? stream_of(NULL, fd) : NULL;
  if (s) s->f = f;
  return f;
}

int w_fclose(FILE *) EXPORT(fclose);
int w_fclose(FILE *f) {
  struct stream *s = active ? stream_of(f, -1) : NULL;
  if (s) untrack(s);
  return real_fclose(f);
}

static void before_seek(FILE *f, off_t off, int whence) {
  struct stream *s = active ? stream_of(f, -1) : NULL;
  if (!s) return;
  /* The PDF writers go back to fill in the length of the last stream. */
  if (s->writes && s->out >= 0) {
    if (whence == SEEK_CUR) off += ftello(f);
    if (whence != SEEK_END && off < outs[s->out].shared)
      give_up("changes output of an earlier page");
  }
  account(s);
  if (whence == SEEK_END) s->eof = 1;
}
int w_fseek(FILE *, long, int) EXPORT(fseek);
int w_fseek(FILE *f, long off, int whence) {
  before_seek(f, off, whence);
  return real_fseek(f, off, whence);
}
int w_fseeko(FILE *, off_t, int) EXPORT(fseeko);
int w_fseeko(FILE *f, off_t off, int whence) {
  before_seek(f, off, whence);
  return real_fseeko(f, off, whence);
}
int w_fseeko64(FILE *, off_t, int) EXPORT(fseeko64);
int w_fseeko64(FILE *f, off_t off, int whence) { return w_fseeko(f, off, whence); }
void w_rewind(FILE *) EXPORT(rewind);
void w_rewind(FILE *f) {
  before_seek(f, 0, SEEK_SET);
  real_rewind(f);
}

static int open_any(const char *path, int flags, mode_t mode) {
  if (!active) return real_open(path, flags, mode);
  char b[PATH_MAX], rel[PATH_MAX];
  const char *r = rel_of(path);
  if (r) r = strcpy(rel, r);
  if ((flags & O_ACCMODE) == O_RDONLY) {
    int o = r ? find_out(r) : -1;
    int fd = real_open(mapped(path, r, b), flags, mode);
    if (fd < 0) {
      if (r) note_seen(r, 0, NULL);
      return fd;
    }
    if (flags & O_DIRECTORY) {
      if (r) give_up("lists a project directory");
      return fd;
    }
    track(NULL, fd, r && o < 0 ? add_dep(r, fd) : -1, o, 0);
    return fd;
  }
  if (!r) {
    int fd = real_open(path, flags, mode);
    if (fd >= 0) track(NULL, fd, -1, -1, 1);
    return fd;
  }
  if (!(flags & O_TRUNC) || !(flags & O_CREAT)) {
    give_up("changes an existing file");
    return real_open(path, flags, mode);
  }
  path = begin_write(path, r, b);
  int fd = real_open(path, flags, mode);
  if (fd >= 0 && active) track(NULL, fd, -1, end_write(path, r), 1);
  return fd;
}
#define OPEN_MODE                                                              \
  mode_t mode = 0;                                                             \
  if (flags & (O_CREAT | O_TMPFILE)) {                                         \
    va_list ap;                                                                \
    va_start(ap, flags);                                                       \
    mode = va_arg(ap, unsigned);                                               \
    va_end(ap);                                                                \
  }
int w_open(const char *, int, ...) EXPORT(open);
int w_open(const char *path, int flags, ...) {
  OPEN_MODE
  return open_any(path, flags, mode);
}
int w_open64(const char *, int, ...) EXPORT(open64);
int w_open64(const char *path, int flags, ...) {
  OPEN_MODE
  return open_any(path, flags, mode);
}
int w_close(int) EXPORT(close);
int w_close(int fd) {
  struct stream *s = active ? stream_of(NULL, fd) : NULL;
  if (s) untrack(s);
  return real_close(fd);
}

int w_access(const char *, int) EXPORT(access);
int w_access(const char *path, int mode) {
  if (probe(path)) {
    if (kind == 'T') return 0;
    errno = ENOENT;
    return -1;
  }
  if (!active) return real_access(path, mode);
  char b[PATH_MAX];
  const char *r = rel_of(path);
  int res = real_access(mapped(path, r, b), mode);
  if (res && r) {
    int e = errno;
    note_seen(r, 0, NULL);
    errno = e;
  }
  return res;
}

static const char *stat_path(const char *path, char *b) {
  if (kind == 'T' && probe(path)) return "/dev/null";
  return active ? mapped(path, rel_of(path), b) : path;
}
static int stat_done(const char *path, int res) {
  const char *r = active ? rel_of(path) : NULL;
  if (!r || find_out(r) >= 0) return res;
  struct stat st;
  int e = errno;
  if (res) note_seen(r, 0, NULL);
  else if (!fstatat(AT_FDCWD, path, &st, 0) && S_ISREG(st.st_mode))
    note_seen(r, 1, &st);
  errno = e;
  return res;
}
#define WRAP_STAT(name)                                                        \
  int w_##name(const char *, void *) EXPORT(name);                             \
  int w_##name(const char *path, void *st) {                                   \
    char b[PATH_MAX];                                                          \
    return stat_done(path, real_##name(stat_path(path, b), st));               \
  }
#define WRAP_XSTAT(name)                                                       \
  int w_##name(int, const char *, void *) EXPORT(name);                        \
  int w_##name(int ver, const char *path, void *st) {                          \
    char b[PATH_MAX];                                                          \
    return stat_done(path, real_##name(ver, stat_path(path, b), st));          \
  }
WRAP_STAT(stat)
WRAP_STAT(stat64)
WRAP_STAT(lstat)
WRAP_STAT(lstat64)
WRAP_XSTAT(__xstat)
WRAP_XSTAT(__xstat64)
WRAP_XSTAT(__lxstat)
WRAP_XSTAT(__lxstat64)

int w_rename(const char *, const char *) EXPORT(rename);
int w_rename(const char *from, const char *to) {
  if (!active) return real_rename(from, to);
  char a[PATH_MAX], b[PATH_MAX], rf[PATH_MAX];
  const char *r = rel_of(from);
  int o = r ? find_out(strcpy(rf, r)) : -1;
  if (o < 0) {
    if (r) give_up("renames a project file");
    return real_rename(from, to);
  }
  r = rel_of(to);
  if (!r) {
    give_up("moves a file out of the project");
    return real_rename(from, to);
  }
  char *rel = strdup(r);
  int old = find_out(rel);
  if (scratch) {
    scratch_path(a, rf);
    scratch_path(b, rel);
    make_parents(b);
    from = a;
    to = b;
  }
  int res = real_rename(from, to);
  if (!res) {
    if (old >= 0 && old != o) {
      free(outs[old].rel);
      outs[old].rel = NULL;
    }
    outs[o].rel = rel;
  }
  return res;
}

static int remove_any(const char *path, int (*real)(const char *)) {
  if (!active) return real(path);
  char b[PATH_MAX];
  const char *r = rel_of(path);
  int o = r ? find_out(r) : -1;
  if (o < 0) {
    /* The run's results replace the project's files when it is done. */
    if (r && scratch) return 0;
    return real(path);
  }
  int res = real(mapped(path, r, b));
  if (!res) {
    outs[o].rel = NULL;
    for (int i = 0; i < n_streams; i++)
      if (streams[i].out == o) give_up("removes a file that is still open");
  }
  return res;
}
int w_remove(const char *) EXPORT(remove);
int w_remove(const char *path) { return remove_any(path, real_remove); }
int w_unlink(const char *) EXPORT(unlink);
int w_unlink(const char *path) { return remove_any(path, real_unlink); }

/* A program the engine starts could read or write anything. */
#define PROGRAM "runs an external program"
FILE *w_popen(const char *, const char *) EXPORT(popen);
FILE *w_popen(const char *cmd, const char *mode) {
  /* the font loader of LuaLaTeX asks for the terminal width */
  if (strcmp(cmd, "tput cols")) give_up(PROGRAM);
  return real_popen(cmd, mode);
}
int w_system(const char *) EXPORT(system);
int w_system(const char *cmd) {
  if (cmd) give_up(PROGRAM);
  return real_system(cmd);
}
int w_execv(const char *, char *const *) EXPORT(execv);
int w_execv(const char *p, char *const *a) {
  give_up(PROGRAM);
  return real_execv(p, a);
}
int w_execvp(const char *, char *const *) EXPORT(execvp);
int w_execvp(const char *p, char *const *a) {
  give_up(PROGRAM);
  return real_execvp(p, a);
}
int w_execve(const char *, char *const *, char *const *) EXPORT(execve);
int w_execve(const char *p, char *const *a, char *const *e) {
  give_up(PROGRAM);
  return real_execve(p, a, e);
}

/* All engines list directories to find names that differ only in case, see
 * folds_ok. Lua code can also list them for its own use. */
DIR *w_opendir(const char *) EXPORT(opendir);
DIR *w_opendir(const char *path) {
  char p[PATH_MAX];
  if (active && lua && snprintf(p, sizeof p, "%s/x", path) < (int)sizeof p &&
      rel_of(p)) {
    int i = 0;
    while (i < n_listeds && strcmp(listeds[i].path, path)) i++;
    if (i == n_listeds) {
      uint64_t names = names_in(path);
      struct listed *l = add_listeds();
      l->path = strdup(path);
      l->names = names;
    }
  }
  return real_opendir(path);
}
