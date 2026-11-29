#pragma once

#include <array>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <numbers>

namespace fortissimo {

/**
 * Single-producer single-consumer queue: the control thread pushes, the audio thread pops.
 * Lock-free and allocation-free (pitfall 14).
 */
template <typename T, size_t Capacity>
class SpscQueue {
  static_assert((Capacity & (Capacity - 1)) == 0, "capacity must be a power of two");

 public:
  bool push(const T& item) noexcept {
    const size_t head = head_.load(std::memory_order_relaxed);
    if (head - tail_.load(std::memory_order_acquire) == Capacity) return false;
    items_[head & (Capacity - 1)] = item;
    head_.store(head + 1, std::memory_order_release);
    return true;
  }

  /** The oldest item without removing it, or nullptr. */
  const T* peek() const noexcept {
    const size_t tail = tail_.load(std::memory_order_relaxed);
    if (tail == head_.load(std::memory_order_acquire)) return nullptr;
    return &items_[tail & (Capacity - 1)];
  }

  void pop() noexcept { tail_.store(tail_.load(std::memory_order_relaxed) + 1, std::memory_order_release); }

 private:
  std::array<T, Capacity> items_{};
  std::atomic<size_t> head_{0};
  std::atomic<size_t> tail_{0};
};

/** Decoded track: interleaved 16-bit PCM (the app memory-maps its cache file). Not owned. */
struct PcmSource {
  const int16_t* data = nullptr;
  int64_t frames = 0;
  int32_t channels = 0;
  double sampleRateHz = 48'000.0;
};

/**
 * What the control thread asks for, each at an exact output frame (the engine's frame counter):
 * the control side then knows the rendered position exactly, by integrating its own commands.
 */
struct PlayerCommand {
  enum class Kind : uint8_t { kStart, kSetRate, kStop };
  Kind kind = Kind::kStop;
  int64_t atFrame = 0;
  /** kStart: source and position (in source frames, fractional) at atFrame. */
  const PcmSource* source = nullptr;
  double positionFrames = 0;
  /** kStart / kSetRate: playback rate (1 = nominal; the trim is within ±0.05 %). */
  double rate = 1.0;
  /** kStart: crossfade from the current voice (re-seek) instead of cutting it. */
  bool crossfade = false;
  /** kStop: fade length. */
  int32_t fadeFrames = 0;
  /** Stream generation it was planned for (see TrackPlayer::nextGeneration). */
  uint32_t generation = 0;
};

/**
 * Plays decoded tracks with a fractional-rate resampler (4-point cubic Hermite), sample-exact
 * scheduling and equal-power crossfades. Real-time safe: render() never allocates, locks or logs.
 */
class TrackPlayer {
 public:
  static constexpr int32_t kCrossfadeFrames = 960;  // 20 ms at 48 kHz

  void setOutputRate(double hz) noexcept { outputRateHz_.store(hz, std::memory_order_relaxed); }
  void setGain(float gain) noexcept { targetGain_.store(gain, std::memory_order_relaxed); }

  /**
   * The output stream was reopened (route change): its frame counter restarted, so every command
   * planned for the old stream is void. The audio thread drops them and silences the old voices.
   */
  uint32_t nextGeneration() noexcept { return generation_.fetch_add(1, std::memory_order_acq_rel) + 1; }
  [[nodiscard]] uint32_t generation() const noexcept { return generation_.load(std::memory_order_acquire); }

  /** Control thread. False if the queue is full (the caller retries next tick). */
  bool post(const PlayerCommand& command) noexcept { return commands_.push(command); }

  /**
   * Audio thread: fills (or, with `add`, mixes into) `frames` interleaved frames starting at
   * output frame `firstFrame`.
   */
  void render(float* out, int32_t frames, int32_t channels, int64_t firstFrame, bool add = false) noexcept {
    const float targetGain = targetGain_.load(std::memory_order_relaxed);
    const float gainStep = (targetGain - gain_) / static_cast<float>(frames > 0 ? frames : 1);
    for (int32_t i = 0; i < frames; ++i) {
      const int64_t frame = firstFrame + i;
      applyCommandsDueAt(frame);
      float left = 0;
      float right = 0;
      for (auto& voice : voices_) renderFrame(voice, left, right);
      gain_ += gainStep;
      for (int32_t c = 0; c < channels; ++c) {
        const float value = (c % 2 == 0 ? left : right) * gain_;
        out[i * channels + c] = add ? out[i * channels + c] + value : value;
      }
    }
    gain_ = targetGain;
  }

  /** True while any voice is audible (for tests and the debug overlay). */
  [[nodiscard]] bool active() const noexcept {
    for (const auto& v : voices_) {
      if (v.source != nullptr) return true;
    }
    return false;
  }

 private:
  struct Voice {
    const PcmSource* source = nullptr;
    double position = 0;  // source frames
    double step = 1;      // source frames per output frame
    double rate = 1;
    // envelope: ramps over `rampFrames` from `rampFrom` to `rampTo` (equal-power shape)
    int32_t rampFrames = 0;
    int32_t rampDone = 0;
    bool rising = true;
    bool dying = false;
  };

  static float sampleAt(const PcmSource& s, int64_t frame, int32_t channel) noexcept {
    if (frame < 0 || frame >= s.frames) return 0.0f;
    const int32_t c = channel < s.channels ? channel : s.channels - 1;
    return static_cast<float>(s.data[frame * s.channels + c]) * (1.0f / 32'767.0f);
  }

  /** Catmull-Rom (cubic Hermite) through the 4 samples around `position`. */
  static float interpolate(const PcmSource& s, double position, int32_t channel) noexcept {
    const double base = std::floor(position);
    const auto i = static_cast<int64_t>(base);
    const auto t = static_cast<float>(position - base);
    const float y0 = sampleAt(s, i - 1, channel);
    const float y1 = sampleAt(s, i, channel);
    const float y2 = sampleAt(s, i + 1, channel);
    const float y3 = sampleAt(s, i + 2, channel);
    const float a = -0.5f * y0 + 1.5f * y1 - 1.5f * y2 + 0.5f * y3;
    const float b = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
    const float c = -0.5f * y0 + 0.5f * y2;
    return ((a * t + b) * t + c) * t + y1;
  }

  static float envelope(Voice& v) noexcept {
    if (v.rampFrames == 0) return v.dying ? 0.0f : 1.0f;
    const float x = static_cast<float>(v.rampDone) / static_cast<float>(v.rampFrames);
    const float half = static_cast<float>(std::numbers::pi / 2);
    const float level = v.rising ? std::sin(x * half) : std::cos(x * half);
    if (v.rampDone < v.rampFrames) {
      ++v.rampDone;
    } else {
      v.rampFrames = 0;
      if (v.dying) v.source = nullptr;
    }
    return level;
  }

  void renderFrame(Voice& v, float& left, float& right) noexcept {
    if (v.source == nullptr) return;
    const float level = envelope(v);
    if (v.source == nullptr) return;
    left += interpolate(*v.source, v.position, 0) * level;
    right += interpolate(*v.source, v.position, 1) * level;
    v.position += v.step;
    if (v.position >= static_cast<double>(v.source->frames) + 2) v.source = nullptr;
  }

  double stepFor(const PcmSource& source, double rate) const noexcept {
    const double out = outputRateHz_.load(std::memory_order_relaxed);
    return rate * source.sampleRateHz / (out > 0 ? out : source.sampleRateHz);
  }

  void fadeOut(Voice& v, int32_t frames) noexcept {
    if (v.source == nullptr) return;
    if (frames <= 0) {
      v.source = nullptr;
      return;
    }
    v.rampFrames = frames;
    v.rampDone = 0;
    v.rising = false;
    v.dying = true;
  }

  void applyCommandsDueAt(int64_t frame) noexcept {
    const uint32_t generation = generation_.load(std::memory_order_acquire);
    if (generation != seenGeneration_) {
      seenGeneration_ = generation;
      for (auto& v : voices_) v.source = nullptr;
    }
    while (const PlayerCommand* c = commands_.peek()) {
      if (c->generation != generation) {
        commands_.pop();  // planned for a stream that no longer exists
        continue;
      }
      if (c->atFrame > frame) return;
      Voice& current = voices_[currentVoice_];
      switch (c->kind) {
        case PlayerCommand::Kind::kStart: {
          if (c->source == nullptr) break;
          fadeOut(current, c->crossfade ? kCrossfadeFrames : 0);
          currentVoice_ ^= 1u;
          Voice& next = voices_[currentVoice_];
          next = Voice{};
          next.source = c->source;
          // a command that arrived late still lands where it would have been by now
          next.rate = c->rate;
          next.step = stepFor(*c->source, c->rate);
          next.position = c->positionFrames + next.step * static_cast<double>(frame - c->atFrame);
          if (c->crossfade) {
            next.rampFrames = kCrossfadeFrames;
            next.rising = true;
          }
          break;
        }
        case PlayerCommand::Kind::kSetRate:
          if (current.source != nullptr && !current.dying) {
            const double newStep = stepFor(*current.source, c->rate);
            // applied late: catch up as if the new rate had started at atFrame
            current.position += (newStep - current.step) * static_cast<double>(frame - c->atFrame);
            current.rate = c->rate;
            current.step = newStep;
          }
          break;
        case PlayerCommand::Kind::kStop:
          fadeOut(current, c->fadeFrames);
          break;
      }
      commands_.pop();
    }
  }

  SpscQueue<PlayerCommand, 64> commands_;
  std::array<Voice, 2> voices_{};
  unsigned currentVoice_ = 0;
  std::atomic<double> outputRateHz_{48'000.0};
  std::atomic<float> targetGain_{1.0f};
  std::atomic<uint32_t> generation_{0};
  uint32_t seenGeneration_ = 0;
  float gain_ = 1.0f;
};

}  // namespace fortissimo
