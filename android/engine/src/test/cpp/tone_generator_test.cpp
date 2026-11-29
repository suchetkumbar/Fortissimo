// Host-side tests for real-time DSP that has no Android dependency. Dependency-free on purpose:
// build with any C++20 compiler via this directory's CMakeLists.txt (CI runs it on Linux).
#include <cmath>
#include <cstdio>
#include <vector>

#include "fortissimo/tone_generator.h"

namespace {
int failures = 0;

void check(bool condition, const char* what) {
  if (!condition) {
    std::printf("FAIL: %s\n", what);
    ++failures;
  }
}

std::vector<float> render(fortissimo::ToneGenerator& tone, int frames, int channels) {
  std::vector<float> out(static_cast<size_t>(frames * channels), -99.0f);
  tone.render(out.data(), frames, channels);
  return out;
}

void producesTheRequestedFrequency() {
  fortissimo::ToneGenerator tone;
  tone.setSampleRate(48'000);
  tone.setFrequency(1'000);
  tone.setGain(0.5f);
  render(tone, 480, 1);  // settle the gain ramp
  const auto out = render(tone, 48'000, 1);
  int crossings = 0;
  for (size_t i = 1; i < out.size(); ++i) {
    if ((out[i - 1] < 0) != (out[i] < 0)) ++crossings;
  }
  check(crossings >= 1'998 && crossings <= 2'002, "1 kHz tone has ~2000 zero crossings per second");
}

void staysWithinGainAndWritesEveryChannel() {
  fortissimo::ToneGenerator tone;
  tone.setSampleRate(44'100);
  tone.setGain(0.3f);
  const auto out = render(tone, 4'410, 2);
  bool bounded = true;
  bool channelsEqual = true;
  for (size_t i = 0; i < out.size(); i += 2) {
    bounded = bounded && std::fabs(out[i]) <= 0.3f + 1e-6f && std::isfinite(out[i]);
    channelsEqual = channelsEqual && out[i] == out[i + 1];
  }
  check(bounded, "samples stay within the gain and finite");
  check(channelsEqual, "both channels carry the same tone");
}

void rampsGainWithoutJumps() {
  fortissimo::ToneGenerator tone;
  tone.setSampleRate(48'000);
  tone.setFrequency(10);  // slow, so sample-to-sample change comes from the gain ramp
  tone.setGain(1.0f);
  render(tone, 4'800, 1);
  tone.setGain(0.0f);
  const auto out = render(tone, 256, 1);
  float maxStep = 0;
  for (size_t i = 1; i < out.size(); ++i) maxStep = std::fmax(maxStep, std::fabs(out[i] - out[i - 1]));
  check(maxStep < 0.01f, "a gain change ramps over the block instead of jumping");
  check(std::fabs(out.back()) < 1e-6f, "the ramp ends at the target gain");
}

void isContinuousAcrossBlocks() {
  fortissimo::ToneGenerator a;
  fortissimo::ToneGenerator b;
  for (auto* t : {&a, &b}) {
    t->setSampleRate(48'000);
    t->setFrequency(440);
    t->setGain(0.5f);
    render(*t, 64, 1);  // settle the gain ramp: this test is about phase, not the ramp
  }
  const auto whole = render(a, 960, 1);
  auto first = render(b, 480, 1);
  const auto second = render(b, 480, 1);
  first.insert(first.end(), second.begin(), second.end());
  float maxDiff = 0;
  for (size_t i = 0; i < whole.size(); ++i) maxDiff = std::fmax(maxDiff, std::fabs(whole[i] - first[i]));
  check(maxDiff < 1e-6f, "two blocks equal one block of twice the size (no phase reset)");
}

void ignoresEmptyRenders() {
  fortissimo::ToneGenerator tone;
  float sample = 7.0f;
  tone.render(&sample, 0, 1);
  tone.render(&sample, 1, 0);
  check(sample == 7.0f, "zero frames or channels writes nothing");
}
}  // namespace

int main() {
  producesTheRequestedFrequency();
  staysWithinGainAndWritesEveryChannel();
  rampsGainWithoutJumps();
  isContinuousAcrossBlocks();
  ignoresEmptyRenders();
  std::printf("%s (%d failure%s)\n", failures == 0 ? "PASS" : "FAIL", failures, failures == 1 ? "" : "s");
  return failures == 0 ? 0 : 1;
}
