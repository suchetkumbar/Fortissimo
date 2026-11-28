#include <jni.h>

#include "fortissimo/audio_engine.h"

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

/** [sampleRate, framesPerBurst, bufferCapacity, channels, audioApi, sharingMode, performanceMode] */
JNIEXPORT jintArray JNICALL Java_dev_fortissimo_engine_NativeBridge_streamInfo(JNIEnv* env, jobject /*self*/,
                                                                               jlong handle) {
  const fortissimo::StreamInfo info = fromHandle(handle)->info();
  const jint values[] = {info.sampleRateHz, info.framesPerBurst, info.bufferCapacityFrames, info.channelCount,
                         info.audioApi,     info.sharingMode,    info.performanceMode};
  jintArray result = env->NewIntArray(7);
  if (result != nullptr) env->SetIntArrayRegion(result, 0, 7, values);
  return result;
}

}  // extern "C"
