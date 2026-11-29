// Host-side tests for the track player (no Android, no Oboe). See CMakeLists.txt for how to run.
#include <cmath>
#include <cstdio>
#include <numbers>
#include <vector>

#include "fortissimo/track_player.h"

namespace {
using fortissimo::PcmSource;
using fortissimo::PlayerCommand;
using fortissimo::TrackPlayer;

int failures = 0;

void check(bool condition, const char* what) {
  if (!condition) {
    std::printf("FAIL: %s\n", what);
    ++failures;
  }
}

constexpr double kRate = 48'000.0;

struct Track {
  std::vector<int16_t> pcm;
  PcmSource source;
};

Track sine(double hz, double seconds) {
  Track t;
  const auto frames = static_cast<int64_t>(seconds * kRate);
  t.pcm.resize(static_cast<size_t>(frames * 2));
  for (int64_t i = 0; i < frames; ++i) {
    const auto v = static_cast<int16_t>(std::lround(16'000 * std::sin(2 * std::numbers::pi * hz * static_cast<double>(i) / kRate)));
    t.pcm[static_cast<size_t>(2 * i)] = v;
    t.pcm[static_cast<size_t>(2 * i + 1)] = static_cast<int16_t>(-v);
  }
  t.source = {t.pcm.data(), frames, 2, kRate};
  return t;
}

/** One full-scale click every `periodFrames`, starting at `firstFrame`. */
Track clicks(int64_t frames, int64_t firstFrame, int64_t periodFrames) {
  Track t;
  t.pcm.assign(static_cast<size_t>(frames * 2), 0);
  for (int64_t i = firstFrame; i < frames; i += periodFrames) {
    t.pcm[static_cast<size_t>(2 * i)] = 32'767;
    t.pcm[static_cast<size_t>(2 * i + 1)] = 32'767;
  }
  t.source = {t.pcm.data(), frames, 2, kRate};
  return t;
}

/** Renders `frames` in callback-sized blocks of `block`, as Oboe would. */
std::vector<float> render(TrackPlayer& player, int64_t frames, int32_t block = 192) {
  std::vector<float> out(static_cast<size_t>(frames * 2), -99.0f);
  for (int64_t at = 0; at < frames; at += block) {
    const auto n = static_cast<int32_t>(std::min<int64_t>(block, frames - at));
    player.render(out.data() + at * 2, n, 2, at);
  }
  return out;
}

void resamplesAccuratelyAtATrimmedRate() {
  auto track = sine(1'000, 3);
  TrackPlayer player;
  const double rate = 1.0005;
  player.post({PlayerCommand::Kind::kStart, 0, &track.source, 100.25, rate});
  const auto out = render(player, 96'000);
  double worst = 0;
  for (int64_t i = 10; i < 96'000; ++i) {
    const double position = 100.25 + rate * static_cast<double>(i);
    const double ideal = 16'000.0 / 32'767.0 * std::sin(2 * std::numbers::pi * 1'000 * position / kRate);
    worst = std::fmax(worst, std::fabs(out[static_cast<size_t>(2 * i)] - ideal));
  }
  // −60 dB relative to full scale at 1 kHz (cubic Hermite plus 16-bit quantization)
  check(worst < 1e-3, "trimmed-rate resampling stays within -60 dBFS of the ideal sine");
  check(std::fabs(out[1] + out[0]) < 1e-6f, "the right channel is the source's right channel");
}

/** Output frame at which `sourceFrame` is rendered, integrating the segments we scheduled. */
double predictedOutputFrame(double sourceFrame, const std::vector<PlayerCommand>& segments) {
  for (size_t k = 0; k < segments.size(); ++k) {
    const auto& s = segments[k];
    const double startPos = s.positionFrames;
    const double end = k + 1 < segments.size() ? static_cast<double>(segments[k + 1].atFrame) : 1e18;
    const double at = static_cast<double>(s.atFrame) + (sourceFrame - startPos) / s.rate;
    if (sourceFrame >= startPos && at < end) return at;
  }
  return -1;
}

void schedulesSampleExactlyThroughRateChanges() {
  auto track = clicks(10 * 48'000, 1'000, 4'801);
  TrackPlayer player;
  std::vector<PlayerCommand> segments;
  PlayerCommand start{PlayerCommand::Kind::kStart, 4'321, &track.source, 0.375, 1.0};
  segments.push_back(start);
  player.post(start);
  // trims, as the controller issues them; the next segment's position is where the last left off
  double position = start.positionFrames;
  int64_t lastFrame = start.atFrame;
  double lastRate = 1.0;
  for (auto [atFrame, rate] : {std::pair{60'000LL, 1.0004}, {150'000LL, 0.9996}, {300'000LL, 1.0001}}) {
    position += lastRate * static_cast<double>(atFrame - lastFrame);
    PlayerCommand c{PlayerCommand::Kind::kSetRate, atFrame, nullptr, position, rate};
    segments.push_back(c);
    player.post(c);
    lastFrame = atFrame;
    lastRate = rate;
  }
  const auto out = render(player, 9 * 48'000);
  double worst = 0;
  int found = 0;
  for (int64_t click = 1'000; click < 8 * 48'000; click += 4'801) {
    const double at = predictedOutputFrame(static_cast<double>(click), segments);
    if (at < 0 || at > 9 * 48'000 - 10) continue;
    double sum = 0;
    double weighted = 0;
    const auto center = static_cast<int64_t>(std::lround(at));
    for (int64_t i = center - 4; i <= center + 4; ++i) {
      // the interpolated impulse has small negative lobes; weigh the positive part
      const double v = std::fmax(0.0, static_cast<double>(out[static_cast<size_t>(2 * i)]));
      sum += v;
      weighted += v * static_cast<double>(i);
    }
    if (sum < 0.5) continue;
    worst = std::fmax(worst, std::fabs(weighted / sum - at));
    ++found;
  }
  check(found > 60, "found the clicks");
  check(worst < 1.0, "every click lands within one sample of the predicted output frame");
}

void startsSilentlyBeforeItsFrameAndStopsWithAFade() {
  auto track = sine(440, 2);
  TrackPlayer player;
  player.post({PlayerCommand::Kind::kStart, 1'000, &track.source, 12'000, 1.0});
  PlayerCommand stop{PlayerCommand::Kind::kStop, 20'000};
  stop.fadeFrames = 480;
  player.post(stop);
  const auto out = render(player, 30'000);
  bool silentBefore = true;
  for (int i = 0; i < 2'000; ++i) silentBefore = silentBefore && out[static_cast<size_t>(i)] == 0.0f;
  check(silentBefore, "silent before the start frame");
  check(std::fabs(out[2 * 1'001]) > 0 || std::fabs(out[2 * 1'002]) > 0, "audible right after the start frame");
  bool silentAfter = true;
  for (int i = 2 * 20'482; i < 60'000; ++i) silentAfter = silentAfter && out[static_cast<size_t>(i)] == 0.0f;
  check(silentAfter, "silent after the stop fade");
  float maxStep = 0;
  for (int i = 2 * 19'990; i < 2 * 20'490; i += 2) maxStep = std::fmax(maxStep, std::fabs(out[static_cast<size_t>(i + 2)] - out[static_cast<size_t>(i)]));
  check(maxStep < 0.05f, "the stop fades instead of clicking");
  check(!player.active(), "no voice left after stopping");
}

void reseeksWithAnEqualPowerCrossfade() {
  auto track = sine(440, 4);
  TrackPlayer player;
  player.post({PlayerCommand::Kind::kStart, 0, &track.source, 0, 1.0});
  // jump 25 ms ahead in the same track, crossfaded
  PlayerCommand jump{PlayerCommand::Kind::kStart, 48'000, &track.source, 48'000 + 1'200, 1.0};
  jump.crossfade = true;
  player.post(jump);
  const auto out = render(player, 96'000);
  float maxStep = 0;
  for (int i = 2 * 47'900; i < 2 * 49'100; i += 2) maxStep = std::fmax(maxStep, std::fabs(out[static_cast<size_t>(i + 2)] - out[static_cast<size_t>(i)]));
  check(maxStep < 0.05f, "a crossfaded re-seek has no click");
  // after the crossfade only the new voice plays: compare with the source at the new position
  double worst = 0;
  for (int64_t i = 50'000; i < 60'000; ++i) {
    const double ideal = 16'000.0 / 32'767.0 * std::sin(2 * std::numbers::pi * 440 * static_cast<double>(i + 1'200) / kRate);
    worst = std::fmax(worst, std::fabs(out[static_cast<size_t>(2 * i)] - ideal));
  }
  check(worst < 1e-3, "after the crossfade the output is the new position only");
}

void lateCommandsLandWhereTheyWouldHaveBeen() {
  auto track = clicks(4 * 48'000, 0, 48'000);
  TrackPlayer player;
  // a start meant for frame 0 that only arrives at frame 1000: the click at source 48000 must still
  // come out at output frame 48000
  player.render(std::vector<float>(2'000).data(), 1'000, 2, 0);
  player.post({PlayerCommand::Kind::kStart, 0, &track.source, 0, 1.0});
  std::vector<float> out(static_cast<size_t>(2 * 60'000), 0);
  player.render(out.data(), 60'000, 2, 1'000);
  check(out[static_cast<size_t>(2 * (48'000 - 1'000))] > 0.9f, "a late start keeps the timeline");
}

void queueRefusesWhenFull() {
  TrackPlayer player;
  int accepted = 0;
  for (int i = 0; i < 100; ++i) accepted += player.post({PlayerCommand::Kind::kSetRate, i, nullptr, 0, 1.0}) ? 1 : 0;
  check(accepted == 64, "the command queue holds 64 and then refuses");
}
void aReopenedStreamDropsCommandsForTheOldOne() {
  auto track = sine(440, 2);
  TrackPlayer player;
  player.post({PlayerCommand::Kind::kStart, 0, &track.source, 0, 1.0});
  // a stop far in the future, planned for this stream
  player.post({PlayerCommand::Kind::kStop, 10'000'000});
  render(player, 4'800);
  check(player.active(), "playing before the reopen");
  const uint32_t generation = player.nextGeneration();
  PlayerCommand restart{PlayerCommand::Kind::kStart, 100, &track.source, 0, 1.0};
  restart.generation = generation;
  player.post(restart);
  std::vector<float> out(2 * 1'000, 0);
  player.render(out.data(), 1'000, 2, 0);  // the new stream counts from 0 again
  check(out[2 * 50] == 0.0f, "the old voice is silenced at once");
  check(std::fabs(out[2 * 200]) > 0, "the new plan is not stuck behind the old stream's stop");
}

void mixesIntoTheBufferWhenAsked() {
  auto track = sine(440, 1);
  TrackPlayer player;
  player.post({PlayerCommand::Kind::kStart, 0, &track.source, 0, 1.0});
  std::vector<float> out(2 * 100, 0.25f);
  player.render(out.data(), 100, 2, 0, true);
  const double ideal = 16'000.0 / 32'767.0 * std::sin(2 * std::numbers::pi * 440 * 10 / kRate);
  check(std::fabs(out[2 * 10] - (0.25 + ideal)) < 1e-4, "add mode mixes the track into what is there");
}
}  // namespace

int main() {
  aReopenedStreamDropsCommandsForTheOldOne();
  mixesIntoTheBufferWhenAsked();
  resamplesAccuratelyAtATrimmedRate();
  schedulesSampleExactlyThroughRateChanges();
  startsSilentlyBeforeItsFrameAndStopsWithAFade();
  reseeksWithAnEqualPowerCrossfade();
  lateCommandsLandWhereTheyWouldHaveBeen();
  queueRefusesWhenFull();
  if (failures > 0) {
    std::printf("FAIL (%d failure%s)\n", failures, failures == 1 ? "" : "s");
    return 1;
  }
  std::printf("OK\n");
  return 0;
}
