// Preloaded into the measured app (glibc only): four times a second it appends the allocator's own
// account, `<process> <unix ms> <bytes in use> <bytes free>`. The engine and Node both allocate through it.
// Helper programs the app starts inherit the preload, hence the process number.
#include <malloc.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

static void *report(void *path) {
  FILE *out = fopen(path, "ae");
  const struct timespec pause = {.tv_nsec = 250000000};
  while (out != NULL) {
    struct timespec now;
    const struct mallinfo2 info = mallinfo2();
    clock_gettime(CLOCK_REALTIME, &now);
    fprintf(out, "%d %lld %zu %zu\n", getpid(), (long long)now.tv_sec * 1000 + now.tv_nsec / 1000000,
            info.uordblks + info.hblkhd, info.fordblks);
    fflush(out);
    nanosleep(&pause, NULL);
  }
  return NULL;
}

__attribute__((constructor)) static void start(void) {
  pthread_t thread;
  char *path = getenv("SYTUI_BENCH_MALLOC");
  if (path != NULL && pthread_create(&thread, NULL, report, path) == 0) pthread_detach(thread);
}
