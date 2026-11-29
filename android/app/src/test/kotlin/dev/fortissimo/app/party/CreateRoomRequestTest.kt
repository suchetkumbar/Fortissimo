package dev.fortissimo.app.party

import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Test

class CreateRoomRequestTest {
    @Test
    fun postsAnEmptyJsonObjectNotAnEmptyBody() {
        val request = createRoomRequest("https://192.168.88.5:5173")
        assertEquals("POST", request.method)
        assertEquals("https://192.168.88.5:5173/api/rooms", request.url.toString())
        val body = checkNotNull(request.body)
        assertEquals("application/json; charset=utf-8", body.contentType().toString())
        val bytes = Buffer().also { body.writeTo(it) }.readUtf8()
        assertEquals("{}", bytes)
    }
}
