#pragma once
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <cstdint>
#include <initializer_list>

// All traversal after the trusted framework root is descriptor-relative. Never enumerate
// directories, follow links, remove a whole tree, or touch partial/unknown files.
namespace droy {
struct LocalFd {
    explicit LocalFd(int value) : fd(value) {}
    ~LocalFd() { if (fd >= 0) close(fd); }
    LocalFd(const LocalFd&) = delete;
    int fd;
};
template<class Verify>
void reclaimLegacy(const char* base, int64_t modelBytes, int64_t pieceBytes, Verify verify) {
    constexpr int dirFlags = O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_DIRECTORY;
    LocalFd parent(open(base, dirFlags));
    if (parent.fd < 0) return;
    LocalFd models(openat(parent.fd, "embedding-models", dirFlags));
    if (models.fd < 0) return;
    constexpr auto fingerprint = "c52028955be5a63c31953ab1217ae970f88304e0811017c888c371aa0d56ef25";
    LocalFd legacy(openat(models.fd, fingerprint, dirFlags));
    if (legacy.fd < 0) return;
    for (bool model : {true, false}) {
        const char* name = model ? "model.onnx" : "sentencepiece.bpe.model";
        LocalFd file(openat(legacy.fd, name, O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC));
        struct stat before{}, after{};
        if (file.fd < 0 || fstat(file.fd, &before) || !S_ISREG(before.st_mode) ||
            before.st_nlink != 1 || before.st_size != (model ? modelBytes : pieceBytes)) continue;
        bool valid = verify(file.fd, model);
        if (valid && fstatat(legacy.fd, name, &after, AT_SYMLINK_NOFOLLOW) == 0 &&
            before.st_dev == after.st_dev && before.st_ino == after.st_ino &&
            before.st_size == after.st_size && before.st_ctim.tv_sec == after.st_ctim.tv_sec &&
            before.st_ctim.tv_nsec == after.st_ctim.tv_nsec) unlinkat(legacy.fd, name, 0);
    }
    // Leave empty directories; never unlink a directory replacement by name.
}
}
