#pragma once

#include <atomic>
#include <cstdint>
#include <cstring>

// Exactly one producer (HAL callback) and one consumer (helper main thread).
// Never allocate, lock, wait or perform I/O on the HAL thread.
struct Stereo {
    float left, right;
};
static_assert(sizeof(Stereo) == 8);
static_assert(std::atomic<uint32_t>::is_always_lock_free);

class AudioRing {
    static constexpr uint32_t capacity = 8192;
    Stereo data[capacity]{};
    std::atomic<uint32_t> next{0}, consumed{0};
public:
    // A null right plane means interleaved stereo.
    bool push(const float* input, const float* right, uint32_t frames) {
        const auto end = next.load(std::memory_order_relaxed);
        if (frames > capacity - (end - consumed.load(std::memory_order_acquire)))
            return false;
        for (uint32_t i = 0; i < frames; ++i) {
            data[(end + i) % capacity] = right ? Stereo{input[i], right[i]}
                                                : Stereo{input[2*i], input[2*i+1]};
        }
        next.store(end + frames, std::memory_order_release);
        return true;
    }

    bool push(const Stereo* input, uint32_t frames) {
        const auto end = next.load(std::memory_order_relaxed);
        if (frames > capacity - (end - consumed.load(std::memory_order_acquire))) return false;
        const auto offset = end % capacity;
        const auto first = frames < capacity - offset ? frames : capacity - offset;
        std::memcpy(data + offset, input, sizeof(Stereo) * first);
        std::memcpy(data, input + first, sizeof(Stereo) * (frames - first));
        next.store(end + frames, std::memory_order_release);
        return true;
    }

    bool pop(Stereo* out, uint32_t frames) {
        const auto start = consumed.load(std::memory_order_relaxed);
        if (frames > next.load(std::memory_order_acquire) - start) return false;
        const auto offset = start % capacity;
        const auto first = frames < capacity - offset ? frames : capacity - offset;
        std::memcpy(out, data + offset, sizeof(Stereo) * first);
        std::memcpy(out + first, data, sizeof(Stereo) * (frames - first));
        consumed.store(start + frames, std::memory_order_release);
        return true;
    }
};
