// ABN Helper: starts ABN at login and keeps it running.
// macOS never lets a plain script started at login read an external disk, and doesn't ask either.
// An app with a name can ask: the owner clicks Allow once. This app only waits for the disk and runs abn.sh.
#include <dirent.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
static pid_t child = 0;
static void stop(int s) { if (child > 0) kill(child, s); }

static int mounted(void) {
    struct statfs *m;
    int n = getmntinfo(&m, MNT_NOWAIT);
    for (int i = 0; i < n; i++) if (!strcmp(m[i].f_mntonname, "/Volumes/ssd")) return 1;
    return 0;
}

int main(void) {
    signal(SIGTERM, stop);
    signal(SIGINT, stop);
    while (!mounted()) sleep(2);
    DIR *d = opendir(ABN_ROOT);      // this is where macOS shows the Allow box, and waits for the answer
    if (!d) { perror("ABN can't use the SSD. System Settings > Privacy & Security > Files & Folders > ABN Helper: turn on Removable Volumes"); sleep(60); return 1; }
    closedir(d);
    char *args[] = {"/bin/bash", ABN_ROOT "/scripts/mac/abn.sh", "supervise", NULL};
    if (posix_spawn(&child, args[0], NULL, NULL, args, environ)) { perror("start"); return 1; }
    int status;
    while (waitpid(child, &status, 0) < 0) {}
    return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
