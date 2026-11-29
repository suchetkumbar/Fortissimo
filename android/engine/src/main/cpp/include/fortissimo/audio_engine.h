#pragma once

#include <atomic>
#include <memory>
#include <mutex>

#include <oboe/Oboe.h>

#include "fortissimo/tone_generator.h"
#include "fortissimo/track_player.h"

namespace fortissimo {

/** Facts about the open output stream, for the device check and the debug overlay. */
struct StreamInfo {
  int32_t sampleRateHz = 0;
  int32_t framesPerBurst = 0;
  int32_t bufferCapacityFrames = 0;
  int32_t channelCount = 0;
  /** oboe::AudioApi: 0 unspecified, 1 OpenSL ES, 2 AAudio. */
  int32_t audioApi = 0;
  /** oboe::SharingMode: 0 exclusive, 1 shared. */
  int32_t sharingMode = 0;
  /** oboe::PerformanceMode: 10 none, 11 power saving, 12 low latency. */
  int32_t performanceMode = 0;
  /** AudioDeviceInfo id of the output in use (0 = unknown). */
  int32_t deviceId = 0;
};

/** One AAudio output timestamp: the frame presented at presentedNanos, read at nowNanos (CLOCK_MONOTONIC). */
struct OutputTimestamp {
  bool ok = false;
  int64_t framePosition = 0;
  int64_t presentedNanos = 0;
  int64_t nowNanos = 0;
};

/**
 * Output stream on Oboe (AAudio where available). Owns the real-time callback; everything the UI
 * changes reaches the callback through atomics. Reopens itself when the output device goes away
 * (e.g. headphones or Bluetooth connect), so playback survives route changes.
 */
class AudioEngine : public oboe::AudioStreamDataCallback, public oboe::AudioStreamErrorCallback {
 public:
  AudioEngine() = default;
  ~AudioEngine() override;
  AudioEngine(const AudioEngine&) = delete;
  AudioEngine& operator=(const AudioEngine&) = delete;

  /** Opens and starts the stream; returns an oboe::Result code (0 = OK). */
  int32_t start();
  void stop();

  void setToneGain(float gain) { toneGain_.store(gain, std::memory_order_relaxed); }
  void setToneFrequency(double hz) { toneFrequencyHz_.store(hz, std::memory_order_relaxed); }

  /** The track player (commands, gain); thread-safe as documented on TrackPlayer. */
  TrackPlayer& player() { return player_; }
  /** Index of the next frame the callback will render: the engine's audio clock A (§4.9). */
  [[nodiscard]] int64_t framesWritten() const { return framesWritten_.load(std::memory_order_acquire); }

  [[nodiscard]] StreamInfo info();
  /** Reads the stream's presentation timestamp; not for the audio thread. */
  [[nodiscard]] OutputTimestamp timestamp();
  /** Oboe's estimate of output latency in ms, or a negative value if unavailable. */
  [[nodiscard]] double latencyMillis();

  oboe::DataCallbackResult onAudioReady(oboe::AudioStream* stream, void* audioData,
                                        int32_t numFrames) override;
  void onErrorAfterClose(oboe::AudioStream* stream, oboe::Result error) override;

 private:
  oboe::Result openAndStart();

  std::mutex lifecycle_;  // never taken on the audio thread
  std::shared_ptr<oboe::AudioStream> stream_;
  ToneGenerator tone_;  // touched only on the audio thread once the stream runs
  std::atomic<float> toneGain_{0.0f};
  std::atomic<double> toneFrequencyHz_{440.0};
  std::atomic<bool> wantRunning_{false};
  TrackPlayer player_;
  std::atomic<int64_t> framesWritten_{0};
};

}  // namespace fortissimo
