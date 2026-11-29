#include "fortissimo/audio_engine.h"

#include <android/log.h>
#include <time.h>

namespace fortissimo {
namespace {
constexpr const char* kTag = "FortissimoEngine";
}

AudioEngine::~AudioEngine() { stop(); }

int32_t AudioEngine::start() {
  std::lock_guard lock(lifecycle_);
  wantRunning_.store(true);
  if (stream_ != nullptr) return static_cast<int32_t>(oboe::Result::OK);
  return static_cast<int32_t>(openAndStart());
}

void AudioEngine::stop() {
  std::lock_guard lock(lifecycle_);
  wantRunning_.store(false);
  if (stream_ != nullptr) {
    stream_->stop();
    stream_->close();
    stream_.reset();
  }
}

oboe::Result AudioEngine::openAndStart() {
  oboe::AudioStreamBuilder builder;
  builder.setDirection(oboe::Direction::Output)
      ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
      ->setSharingMode(oboe::SharingMode::Exclusive)
      ->setFormat(oboe::AudioFormat::Float)
      ->setChannelCount(oboe::ChannelCount::Stereo)
      ->setUsage(oboe::Usage::Media)
      ->setContentType(oboe::ContentType::Music)
      ->setDataCallback(this)
      ->setErrorCallback(this);

  const oboe::Result opened = builder.openStream(stream_);
  if (opened != oboe::Result::OK) {
    __android_log_print(ANDROID_LOG_ERROR, kTag, "openStream failed: %s", oboe::convertToText(opened));
    stream_.reset();
    return opened;
  }
  tone_.setSampleRate(stream_->getSampleRate());
  player_.setOutputRate(stream_->getSampleRate());
  framesWritten_.store(0, std::memory_order_release);
  // Keep latency low: two bursts of buffering is the usual safe minimum.
  stream_->setBufferSizeInFrames(stream_->getFramesPerBurst() * 2);

  const oboe::Result started = stream_->requestStart();
  if (started != oboe::Result::OK) {
    __android_log_print(ANDROID_LOG_ERROR, kTag, "requestStart failed: %s", oboe::convertToText(started));
    stream_->close();
    stream_.reset();
  }
  return started;
}

StreamInfo AudioEngine::info() {
  std::lock_guard lock(lifecycle_);
  StreamInfo info;
  if (stream_ == nullptr) return info;
  info.sampleRateHz = stream_->getSampleRate();
  info.framesPerBurst = stream_->getFramesPerBurst();
  info.bufferCapacityFrames = stream_->getBufferCapacityInFrames();
  info.channelCount = stream_->getChannelCount();
  info.audioApi = static_cast<int32_t>(stream_->getAudioApi());
  info.sharingMode = static_cast<int32_t>(stream_->getSharingMode());
  info.performanceMode = static_cast<int32_t>(stream_->getPerformanceMode());
  info.deviceId = stream_->getDeviceId();
  return info;
}

namespace {
int64_t monotonicNanos() {
  timespec now{};
  clock_gettime(CLOCK_MONOTONIC, &now);  // the clock behind System.nanoTime()
  return static_cast<int64_t>(now.tv_sec) * 1'000'000'000 + now.tv_nsec;
}
}  // namespace

OutputTimestamp AudioEngine::timestamp() {
  std::lock_guard lock(lifecycle_);
  OutputTimestamp result;
  if (stream_ == nullptr) return result;
  int64_t framePosition = 0;
  int64_t presentedNanos = 0;
  const oboe::Result r = stream_->getTimestamp(CLOCK_MONOTONIC, &framePosition, &presentedNanos);
  result.nowNanos = monotonicNanos();
  result.ok = r == oboe::Result::OK;
  result.framePosition = framePosition;
  result.presentedNanos = presentedNanos;
  return result;
}

double AudioEngine::latencyMillis() {
  std::lock_guard lock(lifecycle_);
  if (stream_ == nullptr) return -1;
  const auto latency = stream_->calculateLatencyMillis();
  return latency ? latency.value() : -1;
}

oboe::DataCallbackResult AudioEngine::onAudioReady(oboe::AudioStream* stream, void* audioData,
                                                   int32_t numFrames) {
  // Real-time thread: only atomics and the generator; no allocation, locks or logging.
  tone_.setFrequency(toneFrequencyHz_.load(std::memory_order_relaxed));
  tone_.setGain(toneGain_.load(std::memory_order_relaxed));
  auto* out = static_cast<float*>(audioData);
  const int32_t channels = stream->getChannelCount();
  tone_.render(out, numFrames, channels);
  // the stream's own frame counter, so it lines up with AAudio timestamps' frame positions
  const int64_t first = stream->getFramesWritten();
  player_.render(out, numFrames, channels, first, true);
  framesWritten_.store(first + numFrames, std::memory_order_release);
  return oboe::DataCallbackResult::Continue;
}

void AudioEngine::onErrorAfterClose(oboe::AudioStream* stream, oboe::Result error) {
  // Called off the audio thread after Oboe closed the stream, e.g. ErrorDisconnected when the
  // output device changes. Reopen on the new route if the app still wants sound.
  __android_log_print(ANDROID_LOG_WARN, kTag, "stream closed: %s", oboe::convertToText(error));
  // stop() may hold the lock while closing a stream and waiting for Oboe's threads; blocking here
  // could deadlock, and a stop in progress means nobody wants the stream back anyway.
  std::unique_lock lock(lifecycle_, std::try_to_lock);
  if (!lock.owns_lock() || stream != stream_.get()) return;
  stream_.reset();
  player_.nextGeneration();  // the new stream counts frames from 0 again
  if (wantRunning_.load()) openAndStart();
}

}  // namespace fortissimo
