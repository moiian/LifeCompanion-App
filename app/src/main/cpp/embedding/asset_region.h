#pragma once
#include <cstdint>
#include <cstddef>
#include <limits>
#include <stdexcept>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

namespace droy {
struct Region { off_t aligned; size_t delta, mapped; };
inline Region bounds(int64_t offset, int64_t bytes, int64_t fileSize, long page) {
    if (offset < 0 || bytes <= 0 || offset > fileSize || bytes > fileSize-offset || page <= 0)
        throw std::runtime_error("EMBEDDING_ASSET_RANGE");
    const auto delta = static_cast<uint64_t>(offset % page);
    if (uint64_t(bytes) > std::numeric_limits<size_t>::max()-delta ||
        uint64_t(offset)-delta > uint64_t(std::numeric_limits<off_t>::max()))
        throw std::runtime_error("EMBEDDING_ASSET_RANGE");
    return {static_cast<off_t>(uint64_t(offset)-delta), size_t(delta), size_t(bytes)+size_t(delta)};
}
class MappedAsset {
    void* start = MAP_FAILED;
    size_t mapped = 0;
    size_t delta = 0;
public:
    MappedAsset() = default;
    MappedAsset(const MappedAsset&) = delete;
    MappedAsset& operator=(const MappedAsset&) = delete;
    ~MappedAsset() { if (start != MAP_FAILED) munmap(start, mapped); }
    void open(int fd, int64_t offset, int64_t bytes, int64_t expected) {
        struct stat s{};
        if (start != MAP_FAILED || bytes != expected || fstat(fd, &s) != 0 || !S_ISREG(s.st_mode))
            throw std::runtime_error("EMBEDDING_ASSET_INVALID");
        const auto r = bounds(offset, bytes, s.st_size, sysconf(_SC_PAGESIZE));
        start = mmap(nullptr, r.mapped, PROT_READ, MAP_PRIVATE, fd, r.aligned);
        if (start == MAP_FAILED) throw std::runtime_error("EMBEDDING_ASSET_MAPPING");
        mapped=r.mapped; delta=r.delta;
    }
    const char* data() const { return static_cast<const char*>(start)+delta; }
};
}
