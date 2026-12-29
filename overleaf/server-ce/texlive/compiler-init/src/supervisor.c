/*
 * compiler-init: the init process of the TeX Live container.
 *
 *   compiler-init serve <control dir> <project dir>
 *       PID 1 of the container: runs all compiles and holds the saved pages
 *   compiler-init engine <pdflatex|xelatex|lualatex> <args...>
 *       starts the TeX engine, for latexmk
 *
 * The protocol is described in README.md.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define GRID 100              /* pages between saved pages in a full run */
#define PAGE_TIMEOUT_MS 20000 /* for one `page` command */
#define KEEP_MAX (8 << 20)
#define MAX_PROCS 64
#define MSG_MAX 65536
#define SCRATCH "/tmp/compiler-init"

/* No parentheses here: the line is echoed in the log, which log parsers read. */
static const char WRAPPER[] =
    "\\ifx\\AddToHook\\undefined\\openin15=/dev/null/compiler-init/old\\relax\\else"
    "\\catcode64=11 "
    "\\newread\\cinit@in"
    "\\gdef\\cinit@n{0}"
    "\\def\\cinit@ck{\\openin\\cinit@in=/dev/null/compiler-init/\\cinit@n\\relax}"
    "\\def\\cinit@page{\\ifnum\\ReadonlyShipoutCounter>\\cinit@n\\relax"
    "\\xdef\\cinit@n{\\the\\ReadonlyShipoutCounter}\\cinit@ck"
    "\\ifeof\\cinit@in\\else\\aftergroup\\cinit@done\\fi\\closein\\cinit@in\\fi}"
    "\\def\\cinit@done{\\global\\output{\\global\\deadcycles0 "
    "\\global\\setbox0\\box255}"
    /* pgf and others write their shared PDF resources at the very end */
    "\\csname @kernel@before@enddocument\\endcsname"
    "\\UseOneTimeHook{enddocument}"
    "\\csname @kernel@after@enddocument\\endcsname\\clearpage"
    "\\UseOneTimeHook{enddocument/afterlastpage}"
    "\\csname @kernel@after@enddocument@afterlastpage\\endcsname\\@@end}"
    /* a page of \enddocument itself: its hooks are under way, so carry on */
    "\\AddToHook{env/document/end}{\\global\\let\\cinit@done\\relax}"
    "\\AddToHook{begindocument/before}{\\cinit@ck\\closein\\cinit@in}"
    "\\AddToHook{begindocument/end}"
    "{\\output\\expandafter{\\the\\output\\cinit@page}}"
    "\\catcode64=12 "
    "\\fi\\csname @@input\\endcsname ";

enum { START = 1, SPACED = 2, BEFORE = 4, TARGET = 8 }; /* why a page is kept */

struct proc {
  int fd;
  pid_t pid;
  char kind; /* 0 unknown, E first run, S saved page, R woken run, T twin */
  int n;     /* page of an S */
  int why;
};
struct watched { /* project files the engine has read, to locate edits */
  char *rel;
  char *data;
  off_t len;
};

struct unread { /* project files TeX did not read itself */
  char *rel;
  uint64_t hash;
};

static struct proc procs[MAX_PROCS];
static struct unread *unread;
static int n_unread, cap_unread;
static struct watched *files;
static int n_files, cap_files;
static char **own; /* files that the runs have written */
static int n_own, cap_own;
static char edits[MSG_MAX / 2]; /* the last ones, see list_edits */
static int listener, control_listener, client = -1;
static const char *ctl, *project;
static char sockpath[108] = SCRATCH "/sock";

static char engine[16];
static int eligible, max_saved;
static char why_not[256] = "no full run yet";
static int keeping; /* the full run is one of `keep` */
static pid_t kept;  /* the engine that it has left */

static enum { IDLE, FULL, PAGE, TWIN, CONVERT, CUT, FINISH, INSTALL } state;
static pid_t job;      /* process whose end the state waits for */
static int target;     /* page wanted */
static int last_saved; /* page of the last evenly spaced save */
static int seq, complete;
static char dir[64]; /* scratch directory of the run, or of the twin */
static int run_day;  /* the date that the saved pages have */
static int64_t started;

static int64_t now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

/* Local time, as in TeX */
static int today(void) {
  time_t t = time(NULL);
  struct tm *d = localtime(&t);
  return d ? d->tm_year * 366 + d->tm_yday : 0;
}

static void answer(const char *fmt, ...) {
  char b[1024];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(b, sizeof b - 1, fmt, ap);
  va_end(ap);
  if (n > (int)sizeof b - 2) n = sizeof b - 2;
  for (int i = 0; i < n; i++)
    if ((unsigned char)b[i] < 32 && b[i] != '\t') b[i] = '?';
  b[n++] = '\n';
  if (client >= 0) send(client, b, n, MSG_NOSIGNAL);
}

static int rm_one(const char *p, const struct stat *s, int t, struct FTW *f) {
  (void)s, (void)t, (void)f;
  return remove(p) && 0;
}
static void rm_tree(const char *p) { nftw(p, rm_one, 16, FTW_DEPTH | FTW_PHYS); }

/* ---- processes ---- */

static void forget(struct proc *p) {
  close(p->fd);
  memset(p, 0, sizeof *p);
  p->fd = -1;
}
static void end(struct proc *p) {
  if (p->pid > 1) kill(p->pid, SIGKILL);
  forget(p);
}
static void end_kinds(const char *kinds) {
  for (int i = 0; i < MAX_PROCS; i++)
    if (procs[i].fd >= 0 && (!procs[i].kind || strchr(kinds, procs[i].kind)))
      end(&procs[i]);
}

/* Parent of a process, 0 for one of `docker exec`, -1 when it is gone or dead */
static pid_t parent_of(pid_t pid) {
  char f[32], b[512], state;
  int parent;
  snprintf(f, sizeof f, "/proc/%d/stat", pid);
  int fd = open(f, O_RDONLY | O_CLOEXEC);
  ssize_t n = fd < 0 ? -1 : read(fd, b, sizeof b - 1);
  if (fd >= 0) close(fd);
  if (n <= 0) return -1;
  b[n] = 0;
  char *p = strrchr(b, ')'); /* the name may hold anything */
  if (!p || sscanf(p + 1, " %c %d", &state, &parent) != 2) return -1;
  return state == 'Z' || state == 'X' ? -1 : parent;
}

static int is_saved(pid_t pid) {
  if (pid == kept) return 1;
  for (int i = 0; i < MAX_PROCS; i++)
    if (procs[i].fd >= 0 && procs[i].kind == 'S' && procs[i].pid == pid) return 1;
  return 0;
}

/* A run of `keep` writes the pid of its engine to this file. */
static void find_kept(void) {
  char b[16] = "";
  int fd = open(SCRATCH "/keep/pid", O_RDONLY | O_CLOEXEC | O_NONBLOCK);
  if (fd >= 0 && read(fd, b, sizeof b - 1) < 0) *b = 0;
  if (fd >= 0) close(fd);
  kept = atoi(b) > 1 ? atoi(b) : 0;
}

/* Ends what a document has started and left behind, as the container stays. Its
 * processes descend from the supervisor. Those of `docker exec` do not: a jump
 * in the PDF or a word count goes on. */
static void end_strays(void) {
  if (getpid() != 1) return;
  for (int tries = 0; tries < 200; tries++) {
    DIR *d = opendir("/proc");
    struct dirent *e;
    int found = 0;
    while (d && (e = readdir(d))) {
      pid_t pid = atoi(e->d_name), up = pid;
      if (pid <= 1 || is_saved(pid)) continue;
      while (up > 1) up = parent_of(up);
      if (up != 1) continue;
      kill(pid, SIGKILL);
      found = 1;
    }
    if (d) closedir(d);
    if (!found) return;
    usleep(1000);
  }
  kill(-1, SIGKILL); /* they start faster than they end */
}

/* No process of a document is left afterwards. */
static void end_all(void) {
  kept = 0;
  end_kinds("ESRT");
  if (job > 0) kill(-job, SIGKILL);
  end_strays();
}

static void not_eligible(const char *why) {
  eligible = 0;
  snprintf(why_not, sizeof why_not, "%s", why);
  end_kinds("S");
}

static void cancel(void) {
  if (state == IDLE) {
    if (kept) kill(kept, SIGSTOP); /* it would read files that are half written */
    return;
  }
  if (state == FULL) {
    if (job > 0) kill(-job, SIGKILL);
    end_all();
    not_eligible("the full run was stopped");
  } else {
    end_kinds("RT");
    if (job > 0) {
      kill(job, SIGKILL);
      kill(-job, SIGKILL);
    }
  }
  job = 0;
  state = IDLE;
}

static void normal(const char *why) {
  cancel();
  answer("normal\t%s", why);
}

static struct proc *kept_for(int why) {
  for (int i = 0; i < MAX_PROCS; i++)
    if (procs[i].fd >= 0 && procs[i].kind == 'S' && (procs[i].why & why))
      return &procs[i];
  return NULL;
}

/* Only one saved page may hold each of the BEFORE and TARGET roles. */
static void take_role(struct proc *p, int why) {
  p->why &= ~(BEFORE | TARGET);
  for (int role = BEFORE; role <= TARGET; role *= 2)
    for (struct proc *o; (why & role) && (o = kept_for(role));) {
      o->why &= ~role;
      if (!o->why) end(o);
    }
  p->why |= why;
}

static void enforce_limit(void) {
  for (;;) {
    int count = 0;
    struct proc *drop = NULL;
    int best = INT_MAX;
    for (int i = 0; i < MAX_PROCS; i++) {
      struct proc *p = &procs[i];
      if (p->fd < 0 || p->kind != 'S') continue;
      count++;
      if (p->why != SPACED) continue;
      int before = 0, after = p->n + GRID;
      for (int j = 0; j < MAX_PROCS; j++) {
        struct proc *q = &procs[j];
        if (q->fd < 0 || q->kind != 'S' || q == p) continue;
        if (q->n <= p->n && q->n > before) before = q->n;
        if (q->n > p->n && q->n < after) after = q->n;
      }
      if (after - before < best) {
        best = after - before;
        drop = p;
      }
    }
    if (count <= max_saved) return;
    if (!drop && state == IDLE) drop = kept_for(TARGET);
    if (!drop) return;
    end(drop);
  }
}

static pid_t spawn(char *const argv[], const char *out, const char *err) {
  pid_t p = fork();
  if (p) return p;
  setpgid(0, 0);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  int fd = open("/dev/null", O_RDWR);
  dup2(fd, 0);
  for (int i = 1; i < 3; i++) {
    const char *f = i == 1 ? out : err;
    int o = f ? open(f, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0666) : fd;
    dup2(o, i);
  }
  if (chdir(project)) _exit(127);
  execvp(argv[0], argv);
  _exit(127);
}

/* ---- finding edits ---- */

static char *slurp(const char *rel, off_t *len) {
  char p[PATH_MAX];
  struct stat st;
  snprintf(p, sizeof p, "%s/%s", project, rel);
  int fd = open(p, O_RDONLY | O_CLOEXEC);
  *len = -1;
  if (fd < 0) return NULL;
  char *b = NULL;
  if (!fstat(fd, &st) && S_ISREG(st.st_mode) && st.st_size <= KEEP_MAX &&
      (b = malloc(st.st_size + 1))) {
    off_t at = 0;
    ssize_t r;
    while (at < st.st_size && (r = read(fd, b + at, st.st_size - at)) > 0) at += r;
    *len = at;
  }
  close(fd);
  return b;
}

static void watch(const char *rel) {
  struct watched *w = NULL;
  for (int i = 0; i < n_files && !w; i++)
    if (!strcmp(files[i].rel, rel)) w = &files[i];
  if (!w) {
    if (n_files == cap_files) {
      cap_files = cap_files ? cap_files * 2 : 64;
      files = realloc(files, cap_files * sizeof *files);
    }
    w = &files[n_files++];
    w->rel = strdup(rel);
    w->data = NULL;
  }
  free(w->data);
  w->data = slurp(rel, &w->len);
}

/* Puts "<offset>\t<file>\n" in `edits` for every file that differs from what was
 * last read. Without any, the previous edits stay. Returns their number. */
static int list_edits(void) {
  int at = 0, count = 0;
  for (int i = 0; i < n_files; i++) {
    struct watched *w = &files[i];
    off_t len, off = 0;
    char *d = slurp(w->rel, &len);
    if (len == w->len && (len < 0 || !memcmp(d, w->data, len))) {
      free(d);
      continue;
    }
    while (d && w->data && off < len && off < w->len && d[off] == w->data[off])
      off++;
    free(w->data);
    w->data = d;
    w->len = len;
    count++;
    if (at + strlen(w->rel) + 32 < sizeof edits)
      at += sprintf(edits + at, "%lld\t%s\n", (long long)off, w->rel);
  }
  return count;
}

static int hash_file(const char *path, uint64_t *out) {
  static char b[(1 << 16) + 8];
  uint64_t h = 0xcbf29ce484222325u;
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return -1;
  for (ssize_t n; (n = read(fd, b, sizeof b - 8)) > 0;) {
    memset(b + n, 0, 8);
    for (ssize_t i = 0; i < n; i += 8) {
      uint64_t w;
      memcpy(&w, b + i, 8);
      h = (h ^ w) * 0x9E3779B97F4A7C15u;
      h ^= h >> 32;
    }
    h += n;
  }
  close(fd);
  *out = h;
  return 0;
}

static int note_unread(const char *p, const struct stat *st, int t, struct FTW *f) {
  (void)st;
  if (t != FTW_F) return 0;
  /* made by the run, except for a bibliography that has the same name */
  if (f->level == 1 && !strncmp(p + f->base, "output.", 7) &&
      strcmp(p + f->base, "output.bib"))
    return 0;
  const char *rel = p + strlen(project) + 1;
  if (!strcmp(rel, ".project-sync-state")) return 0; /* of the compile service */
  for (int i = 0; i < n_files; i++)
    if (!strcmp(files[i].rel, rel)) return 0;
  uint64_t h;
  if (hash_file(p, &h)) return 0;
  if (n_unread == cap_unread) {
    cap_unread = cap_unread ? cap_unread * 2 : 64;
    unread = realloc(unread, cap_unread * sizeof *unread);
  }
  unread[n_unread++] = (struct unread){strdup(rel), h};
  return 0;
}

static void list_unread(void) {
  while (n_unread) free(unread[--n_unread].rel);
  nftw(project, note_unread, 16, FTW_PHYS);
}

static int is_own(const char *rel) {
  for (int i = 0; i < n_own; i++)
    if (!strcmp(own[i], rel)) return 1;
  return 0;
}
static void add_own(const char *rel) {
  if (is_own(rel)) return;
  if (n_own == cap_own) {
    cap_own = cap_own ? cap_own * 2 : 64;
    own = realloc(own, cap_own * sizeof *own);
  }
  own[n_own++] = strdup(rel);
}

/* Such a file may be the source of one that another program makes for TeX: a
 * bibliography, a knitr document, a figure. */
static int rerun; /* see done */
static const char *changed_unread(void) {
  char p[PATH_MAX];
  uint64_t h;
  for (int i = 0; i < n_unread; i++) {
    snprintf(p, sizeof p, "%s/%s", project, unread[i].rel);
    /* The compile service removes such results. The page is still what TeX
     * makes of the project as it is, and latexmk has to run in any case. */
    if (access(p, F_OK) && errno == ENOENT && is_own(unread[i].rel)) {
      rerun = 1;
      continue;
    }
    if (hash_file(p, &h) || h != unread[i].hash) return unread[i].rel;
  }
  return NULL;
}

/* ---- results ---- */

static int cmp_files(const char *a, const char *b) {
  static char x[65536], y[65536];
  int f = open(a, O_RDONLY | O_CLOEXEC), g = open(b, O_RDONLY | O_CLOEXEC);
  int same = f >= 0 && g >= 0;
  while (same) {
    ssize_t n = read(f, x, sizeof x), m = read(g, y, sizeof y);
    if (n != m || n < 0 || memcmp(x, y, n)) same = 0;
    if (n <= 0) break;
  }
  if (f >= 0) close(f);
  if (g >= 0) close(g);
  return !same;
}

/* Copies next to the destination and renames, so that readers and saved pages
 * keep the old file. */
static int install(const char *from, const char *to) {
  static char b[1 << 18];
  char tmp[PATH_MAX + 8];
  snprintf(tmp, sizeof tmp, "%s.init~", to);
  int in = open(from, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  unlink(tmp);
  int out = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
  ssize_t n = -1;
  while (in >= 0 && out >= 0 && (n = read(in, b, sizeof b)) > 0)
    if (write(out, b, n) != n) {
      n = -1;
      break;
    }
  if (in >= 0) close(in);
  if (out >= 0) close(out);
  if (n < 0 || rename(tmp, to)) {
    unlink(tmp);
    return -1;
  }
  return 0;
}

/* rerun stays set until a full run: a client that has sent `cancel` may not
 * look at the answer that said so. */
static int install_failed;
static int install_one(const char *p, const struct stat *st, int t, struct FTW *f) {
  (void)st, (void)f;
  if (t != FTW_F) return 0;
  char to[PATH_MAX];
  const char *rel = p + strlen(dir) + 1, *dot = strrchr(rel, '.');
  snprintf(to, sizeof to, "%s/%s", project, rel);
  if (!(dot && (!strcmp(dot, ".pdf") || !strcmp(dot, ".xdv") ||
                !strcmp(dot, ".log") || !strcmp(dot, ".fls") ||
                !strcmp(dot, ".gz"))) &&
      cmp_files(p, to))
    rerun = 1;
  if (install(p, to)) install_failed = 1;
  return 0;
}

static void finished(void) {
  state = IDLE;
  job = 0;
  rm_tree(dir);
  enforce_limit();
}

static void done(void) {
  install_failed = 0;
  nftw(dir, install_one, 16, FTW_PHYS);
  if (install_failed) return normal("could not write the results");
  finished();
  list_unread();
  answer("done\t%d\t%lld", rerun, (long long)(now_ms() - started));
}

static void make_pdf(void) {
  char xdv[128], pdf[128];
  snprintf(xdv, sizeof xdv, "%s/output.xdv", dir);
  snprintf(pdf, sizeof pdf, "%s/output.pdf", dir);
  /* the options of the LatexMk file */
  char *argv[] = {"xdvipdfmx", "-q", "-z", "6", "-i", "dvipdfmx-unsafe.cfg",
                  "-o", pdf, xdv, NULL};
  job = spawn(argv, NULL, NULL);
}

/* The run got to the end of the document. */
static void at_end(void) {
  char out[128];
  int xe = !strcmp(engine, "xelatex");
  snprintf(out, sizeof out, "%s/output.%s", dir, xe ? "xdv" : "pdf");
  if (access(out, F_OK)) return normal("the run made no output");
  if (!xe) return done();
  state = INSTALL;
  make_pdf();
}

/* The twin has written a PDF that ends with the wanted page. */
static void cut_page(void) {
  char in[128], out[PATH_MAX], page[16], gz[128];
  snprintf(page, sizeof page, "%d", target);
  snprintf(in, sizeof in, "%s/output.pdf", dir);
  snprintf(out, sizeof out, "%s/page.new.pdf", ctl);
  snprintf(gz, sizeof gz, "%s/output.synctex.gz", dir);
  char to[PATH_MAX];
  snprintf(to, sizeof to, "%s/page.synctex.gz", ctl);
  unlink(to);
  if (!access(gz, F_OK)) install(gz, to);
  state = CUT;
  char *argv[] = {"qpdf", "--empty", "--pages", in, page, "--", out, NULL};
  job = spawn(argv, NULL, NULL);
}

static void page_ready(void) {
  char a[PATH_MAX], b[PATH_MAX];
  snprintf(a, sizeof a, "%s/page.new.pdf", ctl);
  snprintf(b, sizeof b, "%s/page.pdf", ctl);
  if (rename(a, b)) return normal("no page was made");
  finished();
  answer("page\t%d\t%lld", target, (long long)(now_ms() - started));
}

static void job_ended(int st) {
  int code = WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
  job = 0;
  switch (state) {
  case FULL:
    state = IDLE;
    rerun = 0;
    if (keeping) find_kept();
    end_strays();
    enforce_limit();
    if (eligible) list_unread();
    answer("exit\t%d", code);
    break;
  case PAGE:
  case FINISH:
    if (code > 1) return normal("the woken run failed");
    if (!complete) return normal("the woken run stopped early");
    at_end();
    break;
  case TWIN:
    if (code > 1) return normal("the page could not be closed");
    if (strcmp(engine, "xelatex")) return cut_page();
    state = CONVERT; /* all pages: later ones use resources of earlier ones */
    make_pdf();
    break;
  case CONVERT:
    if (code) return normal("xdvipdfmx failed");
    cut_page();
    break;
  case CUT:
    if (code && code != 3) return normal("the page could not be cut out");
    page_ready();
    break;
  case INSTALL:
    if (code) return normal("xdvipdfmx failed");
    done();
    break;
  case IDLE:
    break;
  }
}

/* ---- commands ---- */

static void new_dir(void) {
  if (*dir) rm_tree(dir);
  snprintf(dir, sizeof dir, SCRATCH "/%d", ++seq);
  mkdir(dir, 0777);
}

static void twin(struct proc *s) {
  char b[128];
  new_dir();
  snprintf(b, sizeof b, "T %s\n", dir);
  state = TWIN;
  job = 0;
  if (send(s->fd, b, strlen(b), MSG_NOSIGNAL) < 0) normal("a saved page is gone");
}

/* Wakes the best saved page. page 0 = run to the end. */
static void wake(int page) {
  static char b[MSG_MAX];
  cancel();
  started = now_ms();
  target = page;
  complete = 0;
  if (!eligible) return normal(why_not);
  if (run_day != today()) return normal("the date has changed");
  const char *other = changed_unread();
  if (other) {
    snprintf(b, sizeof b, "changed, but not read by TeX itself: %.200s", other);
    return normal(b);
  }
  char bad[256] = "none left";
  for (int i = 0; i < MAX_PROCS; i++)
    if (procs[i].kind == 'S') send(procs[i].fd, "V", 1, MSG_NOSIGNAL);
  for (int i = 0; i < MAX_PROCS; i++) {
    struct proc *p = &procs[i];
    if (p->kind != 'S') continue;
    ssize_t n = recv(p->fd, b, sizeof b - 1, 0); /* has a timeout */
    b[n < 0 ? 0 : n] = 0;
    if (!strncmp(b, "v 1", 3)) continue;
    if (p->why & START) snprintf(bad, sizeof bad, "changed: %.200s", n > 4 ? b + 4 : "?");
    end(p);
  }
  struct proc *from = NULL, *has = NULL;
  for (int i = 0; i < MAX_PROCS; i++) {
    struct proc *p = &procs[i];
    if (p->kind != 'S') continue;
    if (page && p->n >= page) {
      if (!has || p->n < has->n) has = p;
    } else if (!from || p->n > from->n) {
      from = p;
    }
  }
  if (has) {
    return twin(has);
  }
  if (!from) return normal(bad);
  new_dir();
  /* The page before the edits stays when more pages are made without a new one. */
  struct proc *before = kept_for(BEFORE);
  if (list_edits() && page && (!before || from->n > before->n))
    take_role(from, BEFORE);
  sprintf(b, "R %s\n%s", dir, edits);
  last_saved = from->n - from->n % GRID;
  state = page ? PAGE : FINISH;
  if (send(from->fd, b, strlen(b), MSG_NOSIGNAL) < 0) normal("a saved page is gone");
}

static long pss_of(pid_t pid) {
  char f[64], line[256];
  long kb, pss = 0;
  snprintf(f, sizeof f, "/proc/%d/smaps_rollup", pid);
  FILE *s = fopen(f, "r");
  while (s && fgets(line, sizeof line, s))
    if (sscanf(line, "Pss: %ld", &kb) == 1) pss += kb;
  if (s) fclose(s);
  return pss;
}

static void status(void) {
  char list[512] = "";
  long pss = kept ? pss_of(kept) : 0;
  for (int n = -1;;) {
    struct proc *p = NULL;
    for (int i = 0; i < MAX_PROCS; i++)
      if (procs[i].kind == 'S' && procs[i].n > n && (!p || procs[i].n < p->n))
        p = &procs[i];
    if (!p) break;
    n = p->n;
    sprintf(list + strlen(list), "%s%d", *list ? "," : "", n);
    pss += pss_of(p->pid);
  }
  answer("status\t%s\t%s\t%ld\t%s", *engine ? engine : "-", *list ? list : "-",
         pss, eligible || kept ? "ok" : why_not);
}

static void command(char *line) {
  char *argv[256];
  int n = 0;
  for (char *p = line; n < 255 && p; ) argv[n++] = strsep(&p, "\t");
  argv[n] = NULL;
  if ((!strcmp(argv[0], "full") || !strcmp(argv[0], "keep")) && n > 1) {
    char out[PATH_MAX], err[PATH_MAX];
    cancel();
    keeping = !strcmp(argv[0], "keep");
    if (keeping && kept) {
      end_kinds("ESRT");
      end_strays();
      kill(kept, SIGCONT);
    } else {
      end_all();
    }
    not_eligible("the engine was not run");
    snprintf(out, sizeof out, "%s/stdout", ctl);
    snprintf(err, sizeof err, "%s/stderr", ctl);
    unlink(out);
    unlink(err);
    state = FULL;
    job = spawn(argv + 1, out, err);
  } else if (!strcmp(argv[0], "page") && n == 2 && atoi(argv[1]) > 0) {
    wake(atoi(argv[1]));
  } else if (!strcmp(argv[0], "finish")) {
    wake(0);
  } else if (!strcmp(argv[0], "cancel")) {
    cancel();
    answer("ok");
  } else if (!strcmp(argv[0], "drop")) {
    cancel();
    for (int i = 0; i < MAX_PROCS; i++)
      if (procs[i].kind == 'S' && !(procs[i].why & START)) end(&procs[i]);
    if (kept) {
      kept = 0;
      end_strays();
    }
    answer("ok");
  } else if (!strcmp(argv[0], "free")) {
    cancel();
    end_all();
    not_eligible("the saved pages were released");
    answer("ok");
  } else if (!strcmp(argv[0], "status")) {
    status();
  } else if (!strcmp(argv[0], "stop")) {
    end_all();
    exit(0);
  } else {
    answer("error\tunknown command");
  }
}

/* ---- messages from the engine ---- */

static void at_checkpoint(struct proc *p, int n, int past_edit) {
  char r[8] = "c";
  int why = 0;
  if (state == PAGE && n >= target) {
    *r = 't';
    why = TARGET;
  } else if (n == 0) {
    why = START;
  } else {
    if (n >= last_saved + GRID) {
      why |= SPACED;
      last_saved = n - n % GRID;
    }
    struct proc *before = kept_for(BEFORE);
    if (state == PAGE && !past_edit && (!before || n > before->n)) why |= BEFORE;
  }
  if (why && eligible) sprintf(r, "%c%d", *r == 't' ? 't' : 's', why);
  send(p->fd, r, strlen(r), MSG_NOSIGNAL);
}

static void message(struct proc *p, char *b) {
  switch (b[0]) {
  case 'E': /* a new run of the engine replaces the previous one */
    p->kind = 'E';
    end_kinds("S");
    if (state != FULL) return end(p);
    snprintf(engine, sizeof engine, "%s", b + 2);
    max_saved = !strcmp(engine, "pdflatex") ? 6 : !strcmp(engine, "xelatex") ? 3 : 2;
    eligible = 1;
    run_day = today();
    last_saved = 0;
    for (int i = 0; i < n_files; i++) {
      free(files[i].rel);
      free(files[i].data);
    }
    n_files = 0;
    while (n_own) free(own[--n_own]);
    *edits = 0;
    if (strcmp(engine, "pdflatex") && strcmp(engine, "xelatex") &&
        strcmp(engine, "lualatex")) {
      char why[64];
      snprintf(why, sizeof why, "unsupported compiler: %s", engine);
      not_eligible(why);
    }
    send(p->fd, "k", 1, MSG_NOSIGNAL);
    break;
  case 'O':
    watch(b + 2);
    break;
  case 'W':
    add_own(b + 2);
    break;
  case 'C': {
    int n = 0, past = 0;
    sscanf(b, "C %d %d", &n, &past);
    at_checkpoint(p, n, past);
    break;
  }
  case 'S': {
    if (!eligible) return end(p);
    int was_run = p->kind == 'R';
    p->kind = 'S';
    p->n = atoi(b + 2);
    p->why = 0;
    int why = 0;
    sscanf(b, "S %*d %d", &why);
    take_role(p, why);
    if (was_run && state == PAGE) twin(p);
    enforce_limit();
    break;
  }
  case 'R':
  case 'T':
    if ((b[0] == 'R' && state != PAGE && state != FINISH) ||
        (b[0] == 'T' && state != TWIN) || job || strcmp(b + 2, dir))
      return end(p); /* a late copy from a run that was stopped */
    p->kind = b[0];
    job = p->pid;
    break;
  case 'X':
    complete = 1;
    break;
  case 'N':
    if (p->kind == 'E') {
      not_eligible(b + 2);
    } else {
      char why[300];
      snprintf(why, sizeof why, "%.250s", b + 2);
      normal(why);
    }
    break;
  }
}

/* ---- main loop ---- */

static int listen_on(const char *path, int type) {
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  if (strlen(path) >= sizeof a.sun_path) return -1;
  strcpy(a.sun_path, path);
  unlink(path);
  int s = socket(AF_UNIX, type | SOCK_CLOEXEC, 0);
  if (s < 0 || bind(s, (struct sockaddr *)&a, sizeof a) || listen(s, 64)) return -1;
  chmod(path, 0666);
  return s;
}

static void on_signal(int s) { (void)s; }

static int serve(void) {
  static char in[MSG_MAX], b[MSG_MAX];
  int in_len = 0;
  umask(0);
  rm_tree(SCRATCH);
  mkdir(SCRATCH, 0700);
  prctl(PR_SET_CHILD_SUBREAPER, 1);
  /* SIGCHLD only gets through while polling, so none is missed */
  sigset_t mask, open_mask;
  sigemptyset(&mask);
  sigaddset(&mask, SIGCHLD);
  sigprocmask(SIG_BLOCK, &mask, &open_mask);
  sigdelset(&open_mask, SIGCHLD);
  struct sigaction sa = {.sa_handler = on_signal};
  sigaction(SIGCHLD, &sa, NULL);
  sa.sa_handler = exit;
  if (getpid() == 1) sigaction(SIGTERM, &sa, NULL);
  for (int i = 0; i < MAX_PROCS; i++) procs[i].fd = -1;
  listener = listen_on(sockpath, SOCK_SEQPACKET);
  snprintf(b, sizeof b, "%s/sock", ctl);
  control_listener = listen_on(b, SOCK_STREAM);
  if (listener < 0 || control_listener < 0) {
    perror("compiler-init: listen");
    return 1;
  }
  started = now_ms();
  for (;;) {
    struct pollfd f[MAX_PROCS + 3];
    int n = 0, who[MAX_PROCS];
    f[n++] = (struct pollfd){client >= 0 ? client : control_listener, POLLIN, 0};
    f[n++] = (struct pollfd){listener, POLLIN, 0};
    for (int i = 0; i < MAX_PROCS; i++)
      if (procs[i].fd >= 0) {
        who[n - 2] = i;
        f[n++] = (struct pollfd){procs[i].fd, POLLIN, 0};
      }
    struct timespec t = {1, 0};
    int ready = ppoll(f, n, &t, &open_mask);
    if (ready > 0) {
      for (int i = 2; i < n; i++) {
        struct proc *p = &procs[who[i - 2]];
        if (!f[i].revents || p->fd != f[i].fd) continue;
        ssize_t got = recv(p->fd, b, sizeof b - 1, MSG_DONTWAIT);
        if (got > 0) {
          b[got] = 0;
          message(p, b);
        } else if (got == 0 || errno != EAGAIN) {
          forget(p);
        }
      }
      if (f[1].revents) {
        int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC);
        struct ucred c;
        socklen_t l = sizeof c;
        struct timeval tv = {3, 0};
        int i = 0;
        while (i < MAX_PROCS && procs[i].fd >= 0) i++;
        if (fd >= 0 && i < MAX_PROCS &&
            !getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &c, &l)) {
          setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
          procs[i] = (struct proc){.fd = fd, .pid = c.pid};
        } else if (fd >= 0) {
          close(fd);
        }
      }
      if (f[0].revents && client < 0) {
        client = accept4(control_listener, NULL, NULL, SOCK_CLOEXEC);
        in_len = 0;
        if (client >= 0) answer("compiler-init\t1");
      } else if (f[0].revents) {
        ssize_t got = recv(client, in + in_len, sizeof in - 1 - in_len, 0);
        if (got <= 0) { /* the compile service is gone */
          end_all();
          return 0;
        }
        in_len += got;
        in[in_len] = 0;
        char *line = in, *nl;
        while ((nl = strchr(line, '\n'))) {
          *nl = 0;
          command(line);
          line = nl + 1;
        }
        in_len = strlen(line);
        memmove(in, line, in_len + 1);
      }
    }
    if (client < 0 && now_ms() - started > 60000) return 0; /* nobody came */
    int st;
    pid_t pid;
    while ((pid = waitpid(-1, &st, WNOHANG)) > 0) {
      for (int i = 0; i < MAX_PROCS; i++)
        if (procs[i].fd >= 0 && procs[i].pid == pid) {
          /* read what it still had to say */
          ssize_t got;
          struct proc *p = &procs[i];
          while (p->pid == pid && p->fd >= 0 &&
                 (got = recv(p->fd, b, sizeof b - 1, MSG_DONTWAIT)) > 0) {
            b[got] = 0;
            message(p, b);
          }
          if (p->pid == pid && p->fd >= 0) forget(p);
        }
      if (pid == kept) kept = 0;
      if (pid == job) job_ended(st);
    }
    if ((state == PAGE || state == TWIN || state == CONVERT ||
         state == CUT) &&
        now_ms() - started > PAGE_TIMEOUT_MS)
      normal("the page took too long");
  }
}

/* ---- engine launcher ---- */

static int run_engine(int argc, char **argv) {
  const char *sock = getenv("COMPILER_INIT_SOCK"), *lib = getenv("COMPILER_INIT_LIB");
  char *file = argv[argc - 1], head[2] = "";
  static char arg[PATH_MAX + sizeof WRAPPER + 2];
  int fd = open(file, O_RDONLY | O_CLOEXEC);
  int plain = fd >= 0 && read(fd, head, 2) >= 0 && memcmp(head, "%&", 2);
  if (fd >= 0) close(fd);
  if (sock && lib && plain && argc > 1 && strlen(file) < PATH_MAX) {
    const char *q = strchr(file, ' ') && file[0] != '"' ? "\"" : "";
    snprintf(arg, sizeof arg, "%s%s%s%s", WRAPPER, q, file, q);
    argv[argc - 1] = arg;
    setenv("LD_PRELOAD", lib, 1);
  }
  execvp(argv[0], argv);
  perror(argv[0]);
  return 127;
}

int main(int argc, char **argv) {
  if (argc > 3 && !strcmp(argv[1], "engine")) return run_engine(argc - 2, argv + 2);
  if (argc != 4 || strcmp(argv[1], "serve")) {
    fprintf(stderr, "usage: compiler-init serve <control dir> <project dir>\n");
    return 2;
  }
  ctl = argv[2];
  project = argv[3];
  char self[PATH_MAX] = "";
  if (readlink("/proc/self/exe", self, sizeof self - 4) < 0) return 1;
  strcat(self, ".so"); /* the library lies next to this program */
  setenv("COMPILER_INIT_LIB", self, 1);
  setenv("COMPILER_INIT_SOCK", sockpath, 1);
  setenv("COMPILER_INIT_ROOT", project, 1);
  return serve();
}
