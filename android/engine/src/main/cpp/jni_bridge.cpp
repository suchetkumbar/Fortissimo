#include <jni.h>

#include "fortissimo/audio_engine.h"
#include "fortissimo/mic_probe.h"

// JNI facade for dev.fortissimo.engine.NativeBridge. The Kotlin side owns the handle's lifetime.

namespace {
fortissimo::AudioEngine* fromHandle(jlong handle) {
  return reinterpret_cast<fortissimo::AudioEngine*>(handle);  // NOLINT(performance-no-int-to-ptr)
}
}  // namespace

extern "C" {

JNIEXPORT jlong JNICALL Java_dev_fortissimo_engine_NativeBridge_create(JNIEnv* /*env*/, jobject /*self*/) {
  return reinterpret_cast<jlong>(new fortissimo::AudioEngine());
}

JNIEXPORT void JNICALL Java_dev_fortissimo_engine_NativeBridge_destroy(JNIEnv* /*env*/, jobject /*self*/,
                                                                       jlong handle) {
  delete fromHandle(handle);
}

JNIEXPORT jint JNICALL Java_dev_fortissimo_engine_NativeBridge_start(JNIEnv* /*env*/, jobject /*self*/,
                                                                     jlong handle) {
  return fromHandle(handle)->start();
}

JNIEXPORT void JNICALL Java_dev_fortissimo_engine_NativeBridge_stop(JNIEnv* /*env*/, jobject /*self*/,
                                                                    jlong handle) {
  fromHandle(handle)->stop();
}

JNIEXPORT void JNICALL Java_dev_fortissimo_engine_NativeBridge_setToneGain(JNIEnv* /*env*/, jobject /*self*/,
                                                                           jlong handle, jfloat gain) {
  fromHandle(handle)->setToneGain(gain);
}

JNIEXPORT void JNICALL Java_dev_fortissimo_engine_NativeBridge_setToneFrequency(JNIEnv* /*env*/,
                                                                                jobject /*self*/,
                                                                                jlong handle, jdouble hz) {
  fromHandle(handle)->setToneFrequency(hz);
}

/** [sampleRate, framesPerBurst, bufferCapacity, channels, audioApi, sharingMode, performanceMode, deviceId] */
JNIEXPORT jintArray JNICALL Java_dev_fortissimo_engine_NativeBridge_streamInfo(JNIEnv* env, jobject /*self*/,
                                                                               jlong handle) {
  const fortissimo::StreamInfo info = fromHandle(handle)->info();
  const jint values[] = {info.sampleRateHz, info.framesPerBurst, info.bufferCapacityFrames, info.channelCount,
                         info.audioApi,     info.sharingMode,    info.performanceMode, info.deviceId};
  jintArray result = env->NewIntArray(8);
  if (result != nullptr) env->SetIntArrayRegion(result, 0, 8, values);
  return result;
}

/** [ok (0/1), framePosition, presentedNanos, nowNanos] */
JNIEXPORT jlongArray JNICALL Java_dev_fortissimo_engine_NativeBridge_timestamp(JNIEnv* env, jobject /*self*/,
                                                                               jlong handle) {
  const fortissimo::OutputTimestamp ts = fromHandle(handle)->timestamp();
  const jlong values[] = {ts.ok ? 1 : 0, ts.framePosition, ts.presentedNanos, ts.nowNanos};
  jlongArray result = env->NewLongArray(4);
  if (result != nullptr) env->SetLongArrayRegion(result, 0, 4, values);
  return result;
}

JNIEXPORT jdouble JNICALL Java_dev_fortissimo_engine_NativeBridge_latencyMillis(JNIEnv* /*env*/, jobject /*self*/,
                                                                                jlong handle) {
  return fromHandle(handle)->latencyMillis();
}

/** Wraps a direct ByteBuffer of interleaved 16-bit PCM. The Kotlin side keeps the buffer alive
 * until it has stopped the voice and called releaseSource. */
JNIEXPORT jlong JNICALL Java_dev_fortissimo_engine_NativeBridge_createSource(JNIEnv* env, jobject /*self*/,
                                                                             jobject buffer, jlong frames,
                                                                             jint channels, jdouble sampleRateHz) {
  auto* data = static_cast<const int16_t*>(env->GetDirectBufferAddress(buffer));
  if (data == nullptr || frames <= 0 || channels <= 0) return 0;
  return reinterpret_cast<jlong>(new fortissimo::PcmSource{data, frames, channels, sampleRateHz});
}

JNIEXPORT void JNICALL Java_dev_fortissimo_engine_NativeBridge_releaseSource(JNIEnv* /*env*/, jobject /*self*/,
                                                                             jlong source) {
  delete reinterpret_cast<fortissimo::PcmSource*>(source);  // NOLINT(performance-no-int-to-ptr)
}

/** kind: 0 start, 1 setRate, 2 stop. False if the command queue was full. */
JNIEXPORT jboolean JNICALL Java_dev_fortissimo_engine_NativeBridge_post(JNIEnv* /*env*/, jobject /*self*/,
                                                                        jlong handle, jint kind, jlong atFrame,
                                                                        jlong source, jdouble positionFrames,
                                                                        jdouble rate, jboolean crossfade,
                                                                        jint fadeFrames, jint generation) {
  fortissimo::PlayerCommand c;
  c.kind = static_cast<fortissimo::PlayerCommand::Kind>(kind);
  c.atFrame = atFrame;
  c.source = reinterpret_cast<const fortissimo::PcmSource*>(source);  // NOLINT(performance-no-int-to-ptr)
  c.positionFrames = positionFrames;
  c.rate = rate;
  c.crossfade = crossfade == JNI_TRUE;
  c.fadeFrames = fadeFrames;
  c.generation = static_cast<uint32_t>(generation);
  return fromHandle(handle)->player().post(c) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL Java_dev_fortissimo_engine_NativeBridge_framesWritten(JNIEnv* /*env*/, jobject /*self*/,
                                                                              jlong handle) {
  return fromHandle(handle)->framesWritten();
}

JNIEXPORT jint JNICALL Java_dev_fortissimo_engine_NativeBridge_generation(JNIEnv* /*env*/, jobject /*self*/,
                                                                          jlong handle) {
  return static_cast<jint>(fromHandle(handle)->player().generation());
}

JNIEXPORT void JNICALL Java_dev_fortissimo_engine_NativeBridge_setPlayerGain(JNIEnv* /*env*/, jobject /*self*/,
                                                                             jlong handle, jfloat gain) {
  fromHandle(handle)->player().setGain(gain);
}

/** [result, inputPreset, fellBack, sampleRate, burst, audioApi, sharingMode, performanceMode, deviceId, peak,
 *   framesRead, timestampOk] */
JNIEXPORT jdoubleArray JNICALL Java_dev_fortissimo_engine_NativeBridge_micProbe(JNIEnv* env, jobject /*self*/,
                                                                                jint durationMs) {
  const fortissimo::MicProbeResult r = fortissimo::runMicProbe(durationMs);
  const jdouble values[] = {static_cast<jdouble>(r.result),          static_cast<jdouble>(r.inputPreset),
                            r.fellBack ? 1.0 : 0.0,                  static_cast<jdouble>(r.sampleRateHz),
                            static_cast<jdouble>(r.framesPerBurst),  static_cast<jdouble>(r.audioApi),
                            static_cast<jdouble>(r.sharingMode),     static_cast<jdouble>(r.performanceMode),
                            static_cast<jdouble>(r.deviceId),        static_cast<jdouble>(r.peak),
                            static_cast<jdouble>(r.framesRead),      r.timestampOk ? 1.0 : 0.0};
  jdoubleArray result = env->NewDoubleArray(12);
  if (result != nullptr) env->SetDoubleArrayRegion(result, 0, 12, values);
  return result;
}

}  // extern "C"
