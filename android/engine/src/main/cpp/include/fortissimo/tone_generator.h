#pragma once

#include <cmath>
#include <cstdint>
#include <numbers>

namespace fortissimo {

/**
 * Sine test tone for the audio callback. Real-time safe (pitfall 14): no allocation, no locks, no
 * logging. Gain changes ramp linearly across one render call, so they never click.
 */
class ToneGenerator {
 public:
  void setSampleRate(double sampleRateHz) noexcept {
    sampleRateHz_ = sampleRateHz;
    updateIncrement();
  }

  void setFrequency(double frequencyHz) noexcept {
    frequencyHz_ = frequencyHz;
    updateIncrement();
  }

  /** Target gain; reached by the end of the next render call. */
  void setGain(float gain) noexcept { targetGain_ = gain; }

  [[nodiscard]] float gain() const noexcept { return currentGain_; }

  /** Fills `frames` interleaved frames of `channels` samples with the same tone in every channel. */
  void render(float* interleaved, int32_t frames, int32_t channels) noexcept {
    if (frames <= 0 || channels <= 0) return;
    const float startGain = currentGain_;
    const float step = (targetGain_ - startGain) / static_cast<float>(frames);
    for (int32_t frame = 0; frame < frames; ++frame) {
      const float gain = startGain + step * static_cast<float>(frame + 1);
      const auto sample = static_cast<float>(std::sin(phase_)) * gain;
      for (int32_t channel = 0; channel < channels; ++channel) {
        interleaved[frame * channels + channel] = sample;
      }
      phase_ += increment_;
      if (phase_ >= kTwoPi) phase_ -= kTwoPi;
    }
    currentGain_ = targetGain_;
  }

 private:
  static constexpr double kTwoPi = 2.0 * std::numbers::pi;

  void updateIncrement() noexcept {
    increment_ = sampleRateHz_ > 0 ? kTwoPi * frequencyHz_ / sampleRateHz_ : 0.0;
  }

  double sampleRateHz_ = 48'000.0;
  double frequencyHz_ = 440.0;
  double phase_ = 0.0;
  double increment_ = kTwoPi * 440.0 / 48'000.0;
  float currentGain_ = 0.0f;
  float targetGain_ = 0.0f;
};

}  // namespace fortissimo
