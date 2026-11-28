package dev.fortissimo.core.math

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class ClampTest {
    @Test
    fun `returns the value when it is inside the range`() {
        assertEquals(0.5, clamp(0.5, 0.0, 1.0))
    }

    @Test
    fun `returns the bound when the value is outside the range`() {
        assertEquals(-1.0, clamp(-3.0, -1.0, 1.0))
        assertEquals(1.0, clamp(7.0, -1.0, 1.0))
    }

    @Test
    fun `rejects an inverted or NaN range`() {
        assertFailsWith<IllegalArgumentException> { clamp(0.0, 1.0, -1.0) }
        assertFailsWith<IllegalArgumentException> { clamp(0.0, Double.NaN, 1.0) }
    }

    @Test
    fun `propagates NaN values instead of hiding them`() {
        assertTrue(clamp(Double.NaN, 0.0, 1.0).isNaN())
    }

    @Test
    fun `always lands in the range and is idempotent`() {
        val random = Random(42)
        repeat(10_000) {
            val a = random.nextDouble(-1e9, 1e9)
            val b = random.nextDouble(-1e9, 1e9)
            val lo = minOf(a, b)
            val hi = maxOf(a, b)
            val once = clamp(random.nextDouble(-2e9, 2e9), lo, hi)
            assertTrue(once in lo..hi)
            assertEquals(once, clamp(once, lo, hi))
        }
    }
}
