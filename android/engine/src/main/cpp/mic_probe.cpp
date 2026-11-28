#include "fortissimo/mic_probe.h"

#include <android/log.h>
#include <time.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <memory>
#include <thread>

#include <oboe/Oboe.h>

namespace fortissimo {
namespace {

constexpr const char* kTag = "FortissimoMic";

/** Keeps only the running peak and a frame count; the samples themselves are discarded. */
class PeakListener : public oboe::AudioStreamDataCallback {
 public:
  oboe::DataCallbackResult onAudioReady(oboe::AudioStream* stream, void* audioData,
                                        int32_t numFrames) override {
    const auto* samples = static_cast<const float*>(audioData);
    const int32_t count = numFrames * stream->getChannelCount();
    float peak = peak_.load(std::memory_order_relaxed);
    for (int32_t i = 0; i < count; ++i) peak = std::fmax(peak, std::fabs(samples[i]));
    peak_.store(peak, std::memory_order_relaxed);
    frames_.fetch_add(numFrames, std::memory_order_relaxed);
    return oboe::DataCallbackResult::Continue;
  }

  std::atomic<float> peak_{0.0f};
  std::atomic<int64_t> frames_{0};
};

oboe::Result open(oboe::InputPreset preset, PeakListener& listener, std::shared_ptr<oboe::AudioStream>& stream) {
  oboe::AudioStreamBuilder builder;
  builder.setDirection(oboe::Direction::Input)
      ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
      ->setSharingMode(oboe::SharingMode::Exclusive)
      ->setFormat(oboe::AudioFormat::Float)
      ->setChannelCount(oboe::ChannelCount::Mono)
      ->setInputPreset(preset)
      ->setDataCallback(&listener);
  return builder.openStream(stream);
}

}  // namespace

MicProbeResult runMicProbe(int32_t durationMs) {
  MicProbeResult result;
  PeakListener listener;
  std::shared_ptr<oboe::AudioStream> stream;

  oboe::Result opened = open(oboe::InputPreset::Unprocessed, listener, stream);
  if (opened != oboe::Result::OK) {
    __android_log_print(ANDROID_LOG_WARN, kTag, "unprocessed input refused (%s); trying voice recognition",
                        oboe::convertToText(opened));
    result.fellBack = true;
    opened = open(oboe::InputPreset::VoiceRecognition, listener, stream);
  }
  result.result = static_cast<int32_t>(opened);
  if (opened != oboe::Result::OK) return result;

  result.inputPreset = static_cast<int32_t>(stream->getInputPreset());
  result.sampleRateHz = stream->getSampleRate();
  result.framesPerBurst = stream->getFramesPerBurst();
  result.audioApi = static_cast<int32_t>(stream->getAudioApi());
  result.sharingMode = static_cast<int32_t>(stream->getSharingMode());
  result.performanceMode = static_cast<int32_t>(stream->getPerformanceMode());
  result.deviceId = stream->getDeviceId();

  const oboe::Result started = stream->requestStart();
  result.result = static_cast<int32_t>(started);
  if (started == oboe::Result::OK) {
    std::this_thread::sleep_for(std::chrono::milliseconds(durationMs));
    int64_t framePosition = 0;
    int64_t timeNanos = 0;
    result.timestampOk = stream->getTimestamp(CLOCK_MONOTONIC, &framePosition, &timeNanos) == oboe::Result::OK;
    stream->requestStop();
  }
  stream->close();
  result.peak = listener.peak_.load();
  result.framesRead = listener.frames_.load();
  return result;
}

}  // namespace fortissimo
