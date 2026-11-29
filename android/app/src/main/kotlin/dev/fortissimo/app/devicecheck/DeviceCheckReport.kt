package dev.fortissimo.app.devicecheck

import dev.fortissimo.core.audio.OutputTimestampAssessment
import org.json.JSONArray
import org.json.JSONObject

/** Outcome of a probe the user can run (or not) on the device check screen. */
sealed interface ProbeState<out T> {
    data object NotRun : ProbeState<Nothing>

    data object Running : ProbeState<Nothing>

    data object PermissionDenied : ProbeState<Nothing>

    data class Done<T>(
        val value: T,
    ) : ProbeState<T>

    data class Failed(
        val message: String,
    ) : ProbeState<Nothing>
}

/** The JSON people copy or share from the device check (the Phase 0 manual test asks for it). */
fun deviceCheckReportJson(
    generatedAt: String,
    appVersion: String,
    environment: EnvironmentFacts,
    output: ProbeState<OutputCheck>,
    mic: ProbeState<MicCheck>,
    clockGaps: List<ClockGap>,
): String {
    val root = JSONObject()
    root.put("generatedAt", generatedAt)
    root.put("appVersion", appVersion)
    root.put(
        "environment",
        JSONObject()
            .put("manufacturer", environment.manufacturer)
            .put("model", environment.model)
            .put("androidRelease", environment.androidRelease)
            .put("sdkInt", environment.sdkInt)
            .put("lowLatencyFeature", environment.lowLatencyFeature)
            .put("proAudioFeature", environment.proAudioFeature)
            .put("nativeSampleRateHz", environment.nativeSampleRateHz ?: JSONObject.NULL)
            .put("nativeFramesPerBuffer", environment.nativeFramesPerBuffer ?: JSONObject.NULL)
            .put("unprocessedSourceSupported", environment.unprocessedSourceSupported ?: JSONObject.NULL),
    )
    root.put("output", probeJson(output) { outputJson(it) })
    root.put("mic", probeJson(mic) { micJson(it) })
    root.put(
        "clock",
        JSONObject()
            .put("assessment", assessmentName(assessClock(clockGaps)))
            .put(
                "gaps",
                JSONArray(
                    clockGaps.map { JSONObject().put("monotonicMs", it.monotonicMs).put("boottimeMs", it.boottimeMs) },
                ),
            ),
    )
    return root.toString(2)
}

private fun <T> probeJson(
    state: ProbeState<T>,
    done: (T) -> JSONObject,
): Any =
    when (state) {
        ProbeState.NotRun -> "not run"
        ProbeState.Running -> "running"
        ProbeState.PermissionDenied -> "permission denied"
        is ProbeState.Failed -> JSONObject().put("error", state.message)
        is ProbeState.Done -> done(state.value)
    }

private fun outputJson(o: OutputCheck) =
    JSONObject()
        .put("audioApi", o.stream.audioApi.name)
        .put("sampleRateHz", o.stream.sampleRateHz)
        .put("framesPerBurst", o.stream.framesPerBurst)
        .put("bufferCapacityFrames", o.stream.bufferCapacityFrames)
        .put("exclusive", o.stream.exclusive)
        .put("lowLatency", o.stream.lowLatency)
        .put("route", o.route)
        .put("latencyMs", o.latencyMs ?: JSONObject.NULL)
        .put("timestampSamples", o.timestampSamples)
        .put("timestamps", timestampsJson(o.timestamps))

private fun timestampsJson(a: OutputTimestampAssessment): JSONObject =
    when (a) {
        OutputTimestampAssessment.Missing -> {
            JSONObject().put("status", "missing")
        }

        OutputTimestampAssessment.Zeros -> {
            JSONObject().put("status", "zeros")
        }

        OutputTimestampAssessment.Stalled -> {
            JSONObject().put("status", "stalled")
        }

        is OutputTimestampAssessment.Implausible -> {
            JSONObject().put("status", "implausible").put("reason", a.reason)
        }

        is OutputTimestampAssessment.Ok -> {
            JSONObject()
                .put(
                    "status",
                    "ok",
                ).put("clockRatio", a.clockRatio)
                .put("lagMs", a.lagMs)
        }
    }

private fun micJson(m: MicCheck) =
    JSONObject()
        .put("ok", m.probe.ok)
        .put("oboeResult", m.probe.oboeResult)
        .put("preset", m.probe.preset.name)
        .put("fellBackToVoiceRecognition", m.probe.fellBack)
        .put("sampleRateHz", m.probe.sampleRateHz)
        .put("framesPerBurst", m.probe.framesPerBurst)
        .put("audioApi", m.probe.audioApi.name)
        .put("exclusive", m.probe.exclusive)
        .put("lowLatency", m.probe.lowLatency)
        .put("route", m.route)
        .put("peak", m.probe.peak.toDouble())
        .put("framesRead", m.probe.framesRead)
        .put("timestampOk", m.probe.timestampOk)
        .put("echoCancelerAvailable", m.echoCancelerAvailable)
        .put("noiseSuppressorAvailable", m.noiseSuppressorAvailable)
        .put("gainControlAvailable", m.gainControlAvailable)

fun assessmentName(a: ClockAssessment): String =
    when (a) {
        ClockAssessment.NoData -> "no data"
        is ClockAssessment.KeepsRunning -> "keeps running"
        is ClockAssessment.PausesInSleep -> "pauses in sleep"
        is ClockAssessment.Inconclusive -> "inconclusive"
    }
