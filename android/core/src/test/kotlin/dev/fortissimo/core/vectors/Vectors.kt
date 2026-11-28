package dev.fortissimo.core.vectors

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.math.abs
import kotlin.math.max
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail

/** Golden vectors written by `pnpm vectors` from the TS core (fixtures/vectors, D-026). */
object Vectors {
    fun load(name: String): JsonObject {
        val dir =
            System.getProperty("fortissimo.vectors")
                ?: fail("system property fortissimo.vectors is not set (run the tests through Gradle)")
        val file = File(dir, name)
        if (!file.exists()) fail("missing ${file.path}: run `pnpm vectors` from the repo root")
        return Json.parseToJsonElement(file.readText()).jsonObject
    }
}

val JsonElement.obj: JsonObject get() = jsonObject
val JsonElement.arr: JsonArray get() = jsonArray

fun JsonElement.num(key: String): Double = jsonObject.getValue(key).jsonPrimitive.double

fun JsonElement.numOrNull(key: String): Double? = (jsonObject[key] as? JsonPrimitive)?.doubleOrNull

/** Distance between adjacent doubles near x. */
fun ulp(x: Double): Double = Math.ulp(x)

/** |actual − expected| ≤ n float steps at the larger magnitude involved. */
fun assertUlps(
    expected: Double,
    actual: Double,
    n: Int,
    what: String,
) {
    val tolerance = n * ulp(max(abs(expected), abs(actual)))
    assertTrue(abs(actual - expected) <= tolerance, "$what: expected $expected, got $actual (±$tolerance)")
}

fun assertClose(
    expected: Double,
    actual: Double,
    absolute: Double,
    what: String,
) {
    assertTrue(abs(actual - expected) <= absolute, "$what: expected $expected, got $actual (±$absolute)")
}

/** Same JSON value, comparing numbers numerically (1 == 1.0). */
fun assertJsonEquivalent(
    expected: JsonElement,
    actual: JsonElement,
    path: String = "$",
) {
    when (expected) {
        is JsonObject -> {
            val a = actual as? JsonObject ?: fail("$path: expected an object, got $actual")
            assertEquals(expected.keys, a.keys, "$path: keys")
            for (k in expected.keys) assertJsonEquivalent(expected.getValue(k), a.getValue(k), "$path.$k")
        }

        is JsonArray -> {
            val a = actual as? JsonArray ?: fail("$path: expected an array, got $actual")
            assertEquals(expected.size, a.size, "$path: length")
            expected.indices.forEach { assertJsonEquivalent(expected[it], a[it], "$path[$it]") }
        }

        is JsonNull -> {
            assertEquals(JsonNull, actual, path)
        }

        is JsonPrimitive -> {
            val a = actual as? JsonPrimitive ?: fail("$path: expected a primitive, got $actual")
            if (!expected.isString && expected.doubleOrNull != null) {
                assertEquals(expected.doubleOrNull, a.doubleOrNull, path)
            } else {
                assertEquals(expected, a, path)
            }
        }
    }
}

fun JsonElement.str(key: String): String = jsonObject.getValue(key).jsonPrimitive.content
