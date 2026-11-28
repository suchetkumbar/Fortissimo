package dev.fortissimo.core.protocol

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/** Largest accepted frame, in UTF-16 code units (same as MAX_FRAME_CHARS in TS). */
const val MAX_FRAME_CHARS = 64 * 1024

sealed interface ParseResult<out T> {
    data class Ok<T>(
        val message: T,
    ) : ParseResult<T>

    data class Err(
        val code: ErrorCode,
        val message: String,
        /** The message's `type`, when it could be read. */
        val refType: String?,
    ) : ParseResult<Nothing>
}

/** Strict JSON: unknown keys are errors; optional fields are omitted when absent; nulls are written. */
val ProtocolJson: Json =
    Json {
        classDiscriminator = "type"
        ignoreUnknownKeys = false
        encodeDefaults = false
        explicitNulls = true
        isLenient = false
    }

private val CLIENT_TYPES = setOf("join", "ping", "ready", "prepareFailed", "deviceReport", "updateDevice", "hostAction")
private val SERVER_TYPES = setOf("welcome", "pong", "roomState", "prepare", "timeline", "setDeviceParams", "error")

/** Validates a frame received by a client (same checks, order and error codes as the TS parser). */
fun parseServerMessage(raw: String): ParseResult<ServerMessage> =
    parseWith(raw, ServerMessage.serializer(), SERVER_TYPES, ::validate)

/** Validates a client frame, e.g. to check what this client is about to send. */
fun parseClientMessage(raw: String): ParseResult<ClientMessage> =
    parseWith(raw, ClientMessage.serializer(), CLIENT_TYPES, ::validate)

fun encode(message: ClientMessage): String = ProtocolJson.encodeToString(ClientMessage.serializer(), message)

fun encode(message: ServerMessage): String = ProtocolJson.encodeToString(ServerMessage.serializer(), message)

private fun <T> parseWith(
    raw: String,
    serializer: KSerializer<T>,
    knownTypes: Set<String>,
    validate: (T) -> String?,
): ParseResult<T> {
    if (raw.length > MAX_FRAME_CHARS) {
        return ParseResult.Err(ErrorCode.TooLarge, "frame exceeds $MAX_FRAME_CHARS characters", null)
    }
    val element =
        try {
            ProtocolJson.parseToJsonElement(raw)
        } catch (_: SerializationException) {
            return ParseResult.Err(ErrorCode.BadJson, "frame is not valid JSON", null)
        }
    if (element !is JsonObject) {
        return ParseResult.Err(ErrorCode.InvalidMessage, "message must be a JSON object", null)
    }
    val type = (element["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    val refType = type?.take(40)
    val v = (element["v"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
    if (v != null && v != PROTOCOL_VERSION.toDouble()) {
        return ParseResult.Err(ErrorCode.UnsupportedVersion, "protocol v$v is not supported", refType)
    }
    if (type == null || type !in knownTypes) {
        return ParseResult.Err(ErrorCode.UnknownType, "unknown message type $type", refType)
    }
    if (v == null) return ParseResult.Err(ErrorCode.InvalidMessage, "$type: v: expected $PROTOCOL_VERSION", refType)
    val message =
        try {
            ProtocolJson.decodeFromJsonElement(serializer, element)
        } catch (e: SerializationException) {
            return ParseResult.Err(ErrorCode.InvalidMessage, "$type: ${e.message}", refType)
        } catch (e: IllegalArgumentException) {
            return ParseResult.Err(ErrorCode.InvalidMessage, "$type: ${e.message}", refType)
        }
    // kotlinx coerces some inputs that zod rejects (quoted numbers; null for an optional field). Re-encoding
    // and comparing catches every such case: whatever was coerced doesn't come back the same.
    if (!equivalent(element, ProtocolJson.encodeToJsonElement(serializer, message))) {
        return ParseResult.Err(
            ErrorCode.InvalidMessage,
            "$type: a field has the wrong type or an explicit null",
            refType,
        )
    }
    val problem = validate(message)
    return if (problem == null) {
        ParseResult.Ok(message)
    } else {
        ParseResult.Err(ErrorCode.InvalidMessage, "$type: $problem", refType)
    }
}

/** Same JSON value, with numbers compared numerically (1 == 1.0) and strings never equal to numbers. */
private fun equivalent(
    a: JsonElement,
    b: JsonElement,
): Boolean =
    when (a) {
        is JsonObject -> {
            b is JsonObject && a.keys == b.keys &&
                a.keys.all { equivalent(a.getValue(it), b.getValue(it)) }
        }

        is JsonArray -> {
            b is JsonArray && a.size == b.size && a.indices.all { equivalent(a[it], b[it]) }
        }

        is JsonNull -> {
            b is JsonNull
        }

        is JsonPrimitive -> {
            b is JsonPrimitive &&
                b !is JsonNull &&
                a.isString == b.isString &&
                if (a.isString) {
                    a.content == b.content
                } else {
                    val x = a.doubleOrNull
                    if (x != null) x == b.doubleOrNull else a.content == b.content
                }
        }
    }
