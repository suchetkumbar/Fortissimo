package dev.fortissimo.core.protocol

/*
 * The zod refinements of protocol.ts that the type system can't express: patterns, ranges, lengths.
 * Each function returns "path: problem" for the first violation, or null.
 */

private val ID = Regex("^[A-Za-z0-9_-]{8,64}$")
private val TOKEN = Regex("^[A-Za-z0-9_-]{16,128}$")
private val SHA256 = Regex("^[0-9a-f]{64}$")
private val ROOM_CODE = Regex("^[A-Z0-9]{4,8}$")
private val API_PATH = Regex("^/api/[A-Za-z0-9._~/-]*$")
private val CONTROL_CHAR = Regex("\\p{Cc}")

private class Checks {
    var problem: String? = null

    fun check(
        ok: Boolean,
        path: String,
        what: String,
    ) {
        if (problem == null && !ok) problem = "$path: $what"
    }

    fun id(
        value: String?,
        path: String,
    ) = value?.let { check(ID.matches(it), path, "expected an 8–64 character base64url id") }

    fun token(
        value: String?,
        path: String,
    ) = value?.let { check(TOKEN.matches(it), path, "expected a base64url token") }

    fun sha256(
        value: String?,
        path: String,
    ) = value?.let { check(SHA256.matches(it), path, "expected a lowercase hex SHA-256") }

    fun nonNegative(
        value: Double?,
        path: String,
    ) = value?.let { check(it >= 0, path, "must be ≥ 0") }

    fun nonNegative(
        value: Long?,
        path: String,
    ) = value?.let { check(it >= 0, path, "must be ≥ 0") }

    fun range(
        value: Double?,
        min: Double,
        max: Double,
        path: String,
    ) = value?.let { check(it in min..max, path, "must be in [$min, $max]") }

    fun maxLength(
        value: String?,
        max: Int,
        path: String,
    ) = value?.let { check(it.length <= max, path, "at most $max characters") }

    fun displayName(
        value: String,
        path: String,
    ) {
        check(value.length in 1..40, path, "1–40 characters")
        check(!CONTROL_CHAR.containsMatchIn(value), path, "control characters are not allowed")
    }

    fun apiPath(
        value: String,
        path: String,
    ) {
        check(value.length <= 512, path, "at most 512 characters")
        check(API_PATH.matches(value), path, "expected a same-origin /api/ path")
    }

    fun version(v: Int) = check(v == PROTOCOL_VERSION, "v", "expected $PROTOCOL_VERSION")
}

private fun Checks.capabilities(c: Capabilities) {
    c.sampleRateHz?.let { check(it in 8_000..384_000, "capabilities.sampleRateHz", "must be in [8000, 384000]") }
    maxLength(c.userAgent, 512, "capabilities.userAgent")
}

private fun Checks.hostAction(a: HostAction) {
    when (a) {
        is HostAction.Play -> {
            sha256(a.trackId, "action.trackId")
            nonNegative(a.positionSec, "action.positionSec")
        }

        is HostAction.Seek -> {
            nonNegative(a.positionSec, "action.positionSec")
        }

        is HostAction.SetDeviceParams -> {
            id(a.deviceId, "action.deviceId")
            range(a.gain, 0.0, 2.0, "action.gain")
            range(a.correctionMs, -2_000.0, 2_000.0, "action.correctionMs")
        }

        is HostAction.QueueAdd -> {
            sha256(a.trackId, "action.trackId")
        }

        is HostAction.QueueRemove -> {
            sha256(a.trackId, "action.trackId")
        }

        is HostAction.QueueMove -> {
            sha256(a.trackId, "action.trackId")
            nonNegative(a.toIndex, "action.toIndex")
        }

        HostAction.Pause, HostAction.Skip, HostAction.CloseRoom, is HostAction.SyncTest -> {
            // no constraints beyond the types
        }
    }
}

private fun Checks.room(r: RoomSnapshot) {
    check(ROOM_CODE.matches(r.code), "room.code", "expected 4–8 uppercase letters or digits")
    id(r.hostDeviceId, "room.hostDeviceId")
    check(r.devices.size <= 64, "room.devices", "at most 64")
    r.devices.forEachIndexed { i, d ->
        id(d.deviceId, "room.devices.$i.deviceId")
        displayName(d.name, "room.devices.$i.name")
        check(d.readyTrackIds.size <= 200, "room.devices.$i.readyTrackIds", "at most 200")
        d.readyTrackIds.forEachIndexed { k, t -> sha256(t, "room.devices.$i.readyTrackIds.$k") }
        d.health?.let { h ->
            nonNegative(h.offsetUncertaintyMs, "room.devices.$i.health.offsetUncertaintyMs")
            nonNegative(h.rttMs, "room.devices.$i.health.rttMs")
            nonNegative(h.lastReportAgeMs, "room.devices.$i.health.lastReportAgeMs")
        }
        d.params?.let { p ->
            range(p.gain, 0.0, 2.0, "room.devices.$i.params.gain")
            range(p.correctionMs, -2_000.0, 2_000.0, "room.devices.$i.params.correctionMs")
        }
    }
    check(r.queue.size <= 200, "room.queue", "at most 200")
    r.queue.forEachIndexed { i, q ->
        sha256(q.trackId, "room.queue.$i.trackId")
        maxLength(q.title, 200, "room.queue.$i.title")
        nonNegative(q.durationSec, "room.queue.$i.durationSec")
    }
}

private fun Checks.epoch(
    e: TimelineEpoch,
    path: String,
) {
    nonNegative(e.epochId, "$path.epochId")
    sha256(e.trackId, "$path.trackId")
    when (e) {
        is TimelineEpoch.Playing -> nonNegative(e.anchorPositionSec, "$path.anchorPositionSec")
        is TimelineEpoch.Paused -> nonNegative(e.positionSec, "$path.positionSec")
    }
}

fun validate(message: ClientMessage): String? {
    val c = Checks()
    c.version(message.v)
    when (message) {
        is ClientMessage.Join -> {
            c.token(message.roomToken, "roomToken")
            c.displayName(message.deviceName, "deviceName")
            c.capabilities(message.capabilities)
            c.token(message.hostToken, "hostToken")
            message.resume?.let {
                c.id(it.deviceId, "resume.deviceId")
                c.token(it.resumeSecret, "resume.resumeSecret")
            }
        }

        is ClientMessage.Ping -> {
            c.nonNegative(message.seq, "seq")
        }

        is ClientMessage.Ready -> {
            c.sha256(message.trackId, "trackId")
        }

        is ClientMessage.PrepareFailed -> {
            c.sha256(message.trackId, "trackId")
            c.maxLength(message.reason, 200, "reason")
        }

        is ClientMessage.DeviceReport -> {
            c.nonNegative(message.offsetUncertaintyMs, "offsetUncertaintyMs")
            c.nonNegative(message.rttMs, "rttMs")
            c.nonNegative(message.outputLatencyMs, "outputLatencyMs")
        }

        is ClientMessage.UpdateDevice -> {
            c.displayName(message.deviceName, "deviceName")
        }

        is ClientMessage.HostActionMessage -> {
            c.hostAction(message.action)
        }
    }
    return c.problem
}

fun validate(message: ServerMessage): String? {
    val c = Checks()
    c.version(message.v)
    when (message) {
        is ServerMessage.Welcome -> {
            c.id(message.deviceId, "deviceId")
            c.token(message.resumeSecret, "resumeSecret")
            c.room(message.room)
            message.timeline?.let { c.epoch(it, "timeline") }
        }

        is ServerMessage.Pong -> {
            c.nonNegative(message.seq, "seq")
        }

        is ServerMessage.RoomState -> {
            c.room(message.room)
        }

        is ServerMessage.Prepare -> {
            c.sha256(message.trackId, "trackId")
            c.nonNegative(message.durationSec, "durationSec")
            c.check(message.variants.size in 1..4, "variants", "1–4 variants")
            message.variants.forEachIndexed { i, v ->
                c.apiPath(v.url, "variants.$i.url")
                c.sha256(v.sha256, "variants.$i.sha256")
                c.check(v.bytes > 0, "variants.$i.bytes", "must be > 0")
            }
            c.apiPath(message.excerpt.url, "excerpt.url")
            c.nonNegative(message.excerpt.offsetSec, "excerpt.offsetSec")
            c.check(message.excerpt.durationSec > 0, "excerpt.durationSec", "must be > 0")
        }

        is ServerMessage.Timeline -> {
            c.epoch(message.epoch, "epoch")
        }

        is ServerMessage.SetDeviceParams -> {
            c.range(message.gain, 0.0, 2.0, "gain")
            c.range(message.correctionMs, -2_000.0, 2_000.0, "correctionMs")
        }

        is ServerMessage.Error -> {
            c.maxLength(message.message, 500, "message")
            c.maxLength(message.refType, 40, "refType")
        }
    }
    return c.problem
}
