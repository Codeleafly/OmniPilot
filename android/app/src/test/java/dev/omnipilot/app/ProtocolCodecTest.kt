package dev.omnipilot.app

import dev.omnipilot.app.protocol.AuthResponseMsg
import dev.omnipilot.app.protocol.BinaryFrameCodec
import dev.omnipilot.app.protocol.BinaryFrameMetadata
import dev.omnipilot.app.protocol.Capabilities
import dev.omnipilot.app.protocol.ComboStepSpec
import dev.omnipilot.app.protocol.DeviceStatusMsg
import dev.omnipilot.app.protocol.ErrorCodes
import dev.omnipilot.app.protocol.GestureSegmentSpec
import dev.omnipilot.app.protocol.PermissionsState
import dev.omnipilot.app.protocol.ProtocolJson
import dev.omnipilot.app.protocol.ScreenInfo
import dev.omnipilot.app.protocol.WsEnvelope
import kotlinx.serialization.encodeToString
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolCodecTest {

    @Test
    fun binaryFrameCodec_roundTripsHeaderAndPayload() {
        val pngHeader = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val meta = BinaryFrameMetadata(
            id = "req-42",
            kind = "screenshot",
            mime = "image/png",
            chunkIndex = 0,
            totalChunks = 1,
            sha256 = "abcd",
        )
        val encoded = BinaryFrameCodec.encode(meta, pngHeader)
        val decoded = BinaryFrameCodec.decode(encoded)

        assertEquals(meta, decoded.metadata)
        assertArrayEquals(pngHeader, decoded.payload)
    }

    @Test(expected = IllegalArgumentException::class)
    fun binaryFrameCodec_rejectsShortFrames() {
        BinaryFrameCodec.decode(byteArrayOf(0x00, 0x01))
    }

    @Test
    fun wsEnvelope_decodesAuthChallenge() {
        val raw = """{"type":"auth_challenge","nonce":"abc123","serverTs":1795800000}"""
        val env = ProtocolJson.json.decodeFromString<WsEnvelope>(raw)
        assertEquals("auth_challenge", env.type)
        assertEquals("abc123", env.nonce)
        assertEquals(1795800000L, env.serverTs)
    }

    @Test
    fun gamingDtos_decodeChainedSegmentsAndComboSteps() {
        val segRaw = """[{"strokes":[{"id":"s1","points":[[100,200],[300,200]],"smooth":true,"willContinue":true}]},{"strokes":[{"continuesFrom":"s1","points":[[300,200],[300,400]]}]}]"""
        val segments = ProtocolJson.json.decodeFromString<List<GestureSegmentSpec>>(segRaw)
        assertEquals(2, segments.size)
        assertTrue(segments[0].strokes[0].willContinue)
        assertTrue(segments[0].strokes[0].smooth)
        assertEquals("s1", segments[1].strokes[0].continuesFrom)

        val comboRaw = """[{"type":"joystick","x":240,"y":1800,"angle":90,"distance":150,"buttons":[{"x":900,"y":1750,"atMs":100,"durationMs":60}]},{"type":"wait","durationMs":120},{"type":"key","key":"CTRL+W","action":"press","repeat":2},{"type":"click","x":100,"y":200,"button":"right","clicks":1},{"type":"scroll","direction":"down","amount":3}]"""
        val steps = ProtocolJson.json.decodeFromString<List<ComboStepSpec>>(comboRaw)
        assertEquals(5, steps.size)
        assertEquals(1, steps[0].buttons?.size)
        assertEquals("CTRL+W", steps[2].key)
        assertEquals("press", steps[2].action)
        assertEquals(2, steps[2].repeat)
        assertEquals("right", steps[3].button)
        assertEquals("down", steps[4].direction)
    }

    @Test
    fun outboundMessages_encodePlatformCapabilitiesAndImeState() {
        assertEquals("ERR_UNSUPPORTED", ErrorCodes.ERR_UNSUPPORTED)

        val caps = Capabilities.android(imeActive = true)
        assertTrue("click" in caps)
        assertTrue("scroll" in caps)
        assertTrue("hotkey" in caps)
        assertTrue("ime" in caps)
        assertTrue("webview" !in caps)
        assertTrue("browser" !in caps)
        assertTrue("windows" !in caps)
        assertTrue("shell" !in caps)

        val authJson = ProtocolJson.json.encodeToString(
            AuthResponseMsg(
                deviceId = "dev-1",
                deviceName = "Pixel",
                sdkInt = 34,
                osVersion = "14",
                appVersion = "1.0.0",
                capabilities = caps,
                hmac = "abc",
            ),
        )
        assertTrue(authJson.contains(""""platform":"android""""))
        assertTrue(authJson.contains(""""capabilities":["""))
        assertTrue(authJson.contains(""""hotkey""""))

        val statusJson = ProtocolJson.json.encodeToString(
            DeviceStatusMsg(
                paused = false,
                permissions = PermissionsState(
                    accessibility = true,
                    mediaProjection = false,
                    storage = false,
                    audioRecord = false,
                    notification = true,
                    imeEnabled = true,
                    imeActive = true,
                ),
                screen = ScreenInfo(1080, 2400, 420, 0),
                activePackage = null,
                batteryLevel = 80,
                sdkInt = 34,
                deviceName = "Pixel",
                appVersion = "1.0.0",
                flavor = "github",
                capabilities = caps,
            ),
        )
        assertTrue(statusJson.contains(""""platform":"android""""))
        assertTrue(statusJson.contains(""""imeEnabled":true"""))
        assertTrue(statusJson.contains(""""imeActive":true"""))
        assertTrue(statusJson.contains(""""capabilities":["""))
    }
}
