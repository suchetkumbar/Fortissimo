package dev.fortissimo.app.party

import java.io.ByteArrayOutputStream

/**
 * A minimal FLAC writer for tests: 16-bit stereo, 48 kHz, fixed 4096-sample blocks, VERBATIM
 * subframes (no compression). Enough to exercise the platform's FLAC decoder with known samples,
 * without storing audio in the repository.
 */
object VerbatimFlac {
    private const val BLOCK = 4096

    fun encode(
        left: ShortArray,
        right: ShortArray,
        sampleRateHz: Int = 48_000,
    ): ByteArray {
        require(left.size == right.size)
        require(sampleRateHz == 48_000) { "frame headers below hard-code 48 kHz" }
        val out = ByteArrayOutputStream()
        out.write("fLaC".toByteArray(Charsets.US_ASCII))
        // METADATA_BLOCK_HEADER: last block, type 0 (STREAMINFO), length 34
        out.write(byteArrayOf(0x80.toByte(), 0, 0, 34))
        val info = BitWriter()
        info.bits(BLOCK.toLong(), 16).bits(BLOCK.toLong(), 16) // min/max block size
        info.bits(0, 24).bits(0, 24) // min/max frame size unknown
        info.bits(sampleRateHz.toLong(), 20).bits(1, 3).bits(15, 5) // 2 channels, 16 bits
        info.bits(left.size.toLong(), 36)
        repeat(16) { info.bits(0, 8) } // MD5 unknown
        out.write(info.bytes())

        var frameNumber = 0
        var start = 0
        while (start < left.size) {
            val size = minOf(BLOCK, left.size - start)
            val header = BitWriter()
            header.bits(0b11111111111110, 14).bits(0, 1).bits(0, 1) // sync, reserved, fixed blocking
            header.bits(0b0111, 4) // block size: 16-bit (size − 1) follows
            header.bits(0b1010, 4) // 48 kHz
            header.bits(0b0001, 4) // left, right
            header.bits(0b100, 3).bits(0, 1) // 16 bits per sample, reserved
            require(frameNumber < 128) { "UTF-8 frame numbers above 127 not implemented" }
            header.bits(frameNumber.toLong(), 8)
            header.bits((size - 1).toLong(), 16)
            val headerBytes = header.bytes()
            val frame = ByteArrayOutputStream()
            frame.write(headerBytes)
            frame.write(crc8(headerBytes))
            for (channel in listOf(left, right)) {
                frame.write(0x02) // subframe: VERBATIM, no wasted bits
                for (i in start until start + size) {
                    frame.write(channel[i].toInt() shr 8 and 0xff)
                    frame.write(channel[i].toInt() and 0xff)
                }
            }
            val body = frame.toByteArray()
            val crc = crc16(body)
            out.write(body)
            out.write(crc shr 8 and 0xff)
            out.write(crc and 0xff)
            start += size
            frameNumber++
        }
        return out.toByteArray()
    }

    private fun crc8(data: ByteArray): Int {
        var crc = 0
        for (b in data) {
            crc = crc xor (b.toInt() and 0xff)
            repeat(8) { crc = if (crc and 0x80 != 0) (crc shl 1 xor 0x07) and 0xff else (crc shl 1) and 0xff }
        }
        return crc
    }

    private fun crc16(data: ByteArray): Int {
        var crc = 0
        for (b in data) {
            crc = crc xor ((b.toInt() and 0xff) shl 8)
            repeat(8) { crc = if (crc and 0x8000 != 0) (crc shl 1 xor 0x8005) and 0xffff else (crc shl 1) and 0xffff }
        }
        return crc
    }

    private class BitWriter {
        private val out = ByteArrayOutputStream()
        private var current = 0
        private var used = 0

        fun bits(
            value: Long,
            count: Int,
        ): BitWriter {
            for (i in count - 1 downTo 0) {
                current = current shl 1 or ((value shr i) and 1).toInt()
                used++
                if (used == 8) {
                    out.write(current)
                    current = 0
                    used = 0
                }
            }
            return this
        }

        fun bytes(): ByteArray {
            check(used == 0) { "not byte-aligned" }
            return out.toByteArray()
        }
    }
}
