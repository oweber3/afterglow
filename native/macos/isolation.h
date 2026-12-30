#pragma once

#include <AudioToolbox/AudioToolbox.h>

extern "C" OSStatus vocal_isolation_open_at_rate(double rate, int preferHighQuality, float mix,
                                                 void **handle, double *latency, int *highQuality,
                                                 const char **operation);
extern "C" OSStatus vocal_isolation_render(void *handle, const float *input, float *output);
extern "C" void vocal_isolation_close(void *handle);
