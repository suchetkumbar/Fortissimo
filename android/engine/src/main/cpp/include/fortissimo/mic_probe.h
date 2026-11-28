#pragma once

#include <cstdint>

namespace fortissimo {

/** What a short microphone stream reported. No audio is kept: only levels and stream facts. */
struct MicProbeResult {
  /** oboe::Result of opening the stream (0 = OK). */
  int32_t result = 0;
  /** oboe::InputPreset actually used: 9 unprocessed, 6 voice recognition, 0 unspecified. */
  int32_t inputPreset = 0;
  /** True if the unprocessed preset was refused and voice recognition used instead. */
  bool fellBack = false;
  int32_t sampleRateHz = 0;
  int32_t framesPerBurst = 0;
  int32_t audioApi = 0;
  int32_t sharingMode = 0;
  int32_t performanceMode = 0;
  int32_t deviceId = 0;
  /** Peak absolute sample over the run (0..1+). */
  float peak = 0;
  int64_t framesRead = 0;
  /** Whether input timestamps were available (CLOCK_MONOTONIC). */
  bool timestampOk = false;
};

/**
 * Opens a mono, low-latency input stream asking for the unprocessed preset (falling back to voice
 * recognition), listens for `durationMs`, and closes it. Blocks the calling thread; never call it on
 * the UI or audio thread. Requires RECORD_AUDIO.
 */
MicProbeResult runMicProbe(int32_t durationMs);

}  // namespace fortissimo
