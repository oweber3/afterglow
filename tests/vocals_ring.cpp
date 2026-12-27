// No Core Audio dependencies. Check both buffer layouts, wrap and overflow.
#include "../tools/vocals/mac/stereo.h"
#include <cassert>

int main() {
    AudioRing ring;
    Stereo out[480];
    float left[480], right[480], interleaved[960];
    for (int i = 0; i < 480; ++i) {
        left[i] = interleaved[2*i] = float(i);
        right[i] = interleaved[2*i+1] = -float(i);
    }
    for (int i = 0; i < 100; ++i) {
        assert(!ring.pop(out, 1));
        assert(ring.push(left, right, 480));
        assert(ring.push(interleaved, nullptr, 480));
        for (int j = 0; j < 2; ++j) {
            assert(ring.pop(out, 480));
            for (int k = 0; k < 480; ++k)
                assert(out[k].left == left[k] && out[k].right == right[k]);
        }
    }
    for (int i = 0; i < 17; ++i) assert(ring.push(left, right, 480));
    assert(!ring.push(left, right, 480));
    assert(ring.pop(out, 480) && out[479].left == 479);
}
