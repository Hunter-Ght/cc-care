// Read the process start instant or executable path from the kernel.
#include <errno.h>
#include <inttypes.h>
#include <limits.h>
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc_info.h>
#include <sys/sysctl.h>

static int start_instant(int pid, uint64_t *seconds, uint64_t *micros) {
    struct proc_bsdinfo info;
    memset(&info, 0, sizeof(info));
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) == sizeof(info) &&
        info.pbi_pid == (uint32_t)pid && info.pbi_start_tvsec > 0 && info.pbi_start_tvusec < 1000000) {
        *seconds = info.pbi_start_tvsec;
        *micros = info.pbi_start_tvusec;
        return 0;
    }
    // Restricted system processes can deny proc_pidinfo after reusing an old
    // browser PID. KERN_PROC_PID exposes the same kernel start instant without
    // signalling the process, root privileges, ps, or a weaker identity format.
    int mib[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, pid };
    struct kinfo_proc process;
    memset(&process, 0, sizeof(process));
    size_t size = sizeof(process);
    if (sysctl(mib, 4, &process, &size, NULL, 0) != 0 || size != sizeof(process) ||
        process.kp_proc.p_pid != pid || process.kp_proc.p_starttime.tv_sec <= 0 ||
        process.kp_proc.p_starttime.tv_usec < 0 || process.kp_proc.p_starttime.tv_usec >= 1000000) return 1;
    *seconds = (uint64_t)process.kp_proc.p_starttime.tv_sec;
    *micros = (uint64_t)process.kp_proc.p_starttime.tv_usec;
    return 0;
}

int main(int argc, char **argv) {
    int executable = argc == 3 && strcmp(argv[1], "--executable") == 0;
    if (!executable && argc != 2) return 1;
    const char *pid = argv[executable ? 2 : 1];
    if (pid[0] < '1' || pid[0] > '9') return 1;
    for (const char *p = pid; *p; p++) if (*p < '0' || *p > '9') return 1;
    errno = 0;
    char *end = NULL;
    long value = strtol(pid, &end, 10);
    if (errno || !end || *end || value <= 0 || value > INT_MAX) return 1;
    if (executable) {
        char buffer[PROC_PIDPATHINFO_MAXSIZE];
        if (proc_pidpath((int)value, buffer, sizeof(buffer)) <= 0) return 1;
        return puts(buffer) == EOF ? 1 : 0;
    }
    uint64_t seconds, micros;
    if (start_instant((int)value, &seconds, &micros) != 0) return 1;
    if (printf("proc-start:%" PRIu64 ":%" PRIu64 "\n", seconds, micros) < 0) return 1;
    return 0;
}
