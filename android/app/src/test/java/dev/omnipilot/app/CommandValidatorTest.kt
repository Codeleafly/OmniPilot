package dev.omnipilot.app

import dev.omnipilot.app.protocol.CommandValidator
import dev.omnipilot.app.protocol.ProtocolJson
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CommandValidatorTest {

    private fun obj(raw: String): JsonObject = ProtocolJson.json.parseToJsonElement(raw).jsonObject

    @Test
    fun tapSwipePinchRotateTwoFinger_rejectMalformedPayloads() {
        // String where integer is required
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseTap(obj("""{"x":"100","y":200}"""), isLongPress = false)
        }
        // Negative coordinates
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseTap(obj("""{"x":-1,"y":200}"""), isLongPress = false)
        }
        // Zero duration
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseSwipe(obj("""{"x1":0,"y1":0,"x2":100,"y2":100,"durationMs":0}"""))
        }
        // Curve out of bounds
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseSwipe(obj("""{"x1":0,"y1":0,"x2":100,"y2":100,"curve":9999}"""))
        }
        // Negative scale
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parsePinch(obj("""{"x":500,"y":500,"scale":-1.5}"""))
        }
        // Zero rotate angle
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseRotate(obj("""{"x":500,"y":500,"angle":0}"""))
        }
        // Out of range spacing
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseTwoFingerSwipe(obj("""{"x1":0,"y1":0,"x2":100,"y2":100,"spacing":5}"""))
        }
    }

    @Test
    fun multiTapJoystickGestureCombo_rejectMalformedPayloads() {
        // Single point rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseMultiTap(obj("""{"points":[[100,200]]}"""))
        }
        // Negative point rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseMultiTap(obj("""{"points":[[100,200],[-5,200]]}"""))
        }
        // Non-array waypoints rejected instead of ignored
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseJoystick(obj("""{"x":200,"y":1800,"dx":50,"dy":0,"waypoints":"bad"}"""))
        }
        // Multiple joystick modes rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseJoystick(obj("""{"x":200,"y":1800,"angle":90,"distance":100,"dx":50,"dy":50}"""))
        }
        // Button exceeding joystick duration rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseJoystick(
                obj("""{"x":200,"y":1800,"dx":50,"dy":0,"moveMs":100,"holdMs":100,"buttons":[{"x":900,"y":1700,"atMs":180,"durationMs":60}]}"""),
            )
        }
        // Gesture with both strokes and segments rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseGesture(
                obj("""{"strokes":[{"points":[[10,10]]}],"segments":[{"strokes":[{"points":[[10,10]]}]}]}"""),
            )
        }
        // Gesture uncontinued willContinue rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseGesture(
                obj("""{"segments":[{"strokes":[{"id":"s1","points":[[10,10],[20,20]],"willContinue":true}]},{"strokes":[{"points":[[20,20],[30,30]]}]}]}"""),
            )
        }
        // Combo with invalid key step rejected upfront
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"key","key":"ALT_F4"}]}"""))
        }
        // Combo supports click, move, scroll, and combo key steps
        val desktopParityCombo = CommandValidator.parseCombo(
            obj(
                """{"steps":[
                    {"type":"move","x":300,"y":400},
                    {"type":"click","x":300,"y":400,"button":"right"},
                    {"type":"scroll","direction":"down","amount":4},
                    {"type":"key","key":"ctrl+w","action":"press","repeat":2}
                ]}""",
            ),
        )
        assertEquals(4, desktopParityCombo.size)
        // Combo with invalid click button or scroll direction rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"click","x":10,"y":10,"button":"back"}]}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"scroll","direction":"diagonal"}]}"""))
        }
        // Combo with both steps and burst rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"tap","x":10,"y":10}],"x":10,"y":10,"count":2}"""))
        }
        // Combo burst jitter out of range rejected
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"x":100,"y":100,"count":3,"jitter":500}"""))
        }
        // Combo malformed step JSON throws SerializationException (subclass of IllegalArgumentException)
        assertThrows(SerializationException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"tap","x":"bad"}]}"""))
        }
    }

    @Test
    fun typeKeyScreenshotAudioClipboardLaunch_validateStrictly() {
        val validType = CommandValidator.parseType(obj("""{"text":"-foo 🚀","mode":"step","delayMs":20,"clear":true}"""))
        assertEquals("-foo 🚀", validType.text)
        assertEquals("step", validType.mode)
        assertEquals(20L, validType.delayMs)
        assertTrue(validType.clear)
        assertFalse(validType.submit)

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseType(obj("""{"text":123}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseType(obj("""{"text":"hi","mode":"magic"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseType(obj("""{"text":"hi","delayMs":5000}"""))
        }

        val lockKey = CommandValidator.parseKey(obj("""{"key":"lock_screen"}"""))
        assertEquals("LOCK_SCREEN", lockKey.canonical)
        assertEquals(listOf("LOCK_SCREEN"), lockKey.tokens)
        assertEquals("press", lockKey.action)
        assertEquals(1, lockKey.repeat)
        assertFalse(lockKey.human)

        val comboKey = CommandValidator.parseKey(obj("""{"key":"ctrl+shift+t","action":"down","repeat":4,"human":true}"""))
        assertEquals("CTRL+SHIFT+T", comboKey.canonical)
        assertEquals(listOf("CTRL", "SHIFT", "T"), comboKey.tokens)
        assertEquals("down", comboKey.action)
        assertEquals(4, comboKey.repeat)
        assertTrue(comboKey.human)

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseKey(obj("""{"key":"BACK","repeat":99}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseKey(obj("""{"key":"BACK","action":"hold"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseKey(obj("""{"key":"NOT_A_KEY"}"""))
        }

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseScreenshot(obj("""{"method":"telepathy"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseScreenshot(obj("""{"method":"webview"}"""))
        }

        assertEquals("https://example.com", CommandValidator.parseOpenUrl(obj("""{"url":"https://example.com"}""")))
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseOpenUrl(obj("""{"url":"javascript:alert(1)"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseOpenUrl(obj("""{"url":"file:///etc/passwd"}"""))
        }

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseAudio(obj("""{"durationSec":90,"source":"internal"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseAudio(obj("""{"durationSec":5,"source":"bluetooth"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseClipboard(obj("""{"action":"set"}"""))
        }

        val launchComp = CommandValidator.parseLaunch(obj("""{"packageName":null,"component":"com.example/.MainActivity"}"""))
        assertNull(launchComp.packageName)
        assertNotNull(launchComp.component)
        val launchAppFallback = CommandValidator.parseLaunch(obj("""{"packageName":null,"app":"com.whatsapp"}"""))
        assertEquals("com.whatsapp", launchAppFallback.packageName)
        assertNull(launchAppFallback.component)
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseLaunch(obj("""{"packageName":null,"component":"missing_slash"}"""))
        }
    }

    @Test
    fun clickMoveScroll_validateParityParameters() {
        val leftDouble = CommandValidator.parseClick(obj("""{"x":400,"y":600,"button":"left","clicks":2,"human":true}"""))
        assertEquals("left", leftDouble.button)
        assertEquals(2, leftDouble.clicks)
        assertEquals(50L, leftDouble.durationMs)
        assertTrue(leftDouble.human)

        val rightClick = CommandValidator.parseClick(obj("""{"x":400,"y":600,"button":"right"}"""))
        assertEquals("right", rightClick.button)
        assertEquals(600L, rightClick.durationMs)

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseClick(obj("""{"x":400,"y":600,"button":"extra"}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseClick(obj("""{"x":400,"y":600,"clicks":6}"""))
        }

        val moveXY = CommandValidator.parseMove(obj("""{"x":100,"y":200}"""))
        assertEquals(100, moveXY.x)
        assertEquals(200, moveXY.y)
        assertNull(moveXY.waypoints)

        val moveWp = CommandValidator.parseMove(obj("""{"waypoints":[[10,20],[300,400]],"durationMs":300,"curve":40}"""))
        assertNull(moveWp.x)
        assertEquals(2, moveWp.waypoints?.size)
        assertEquals(40, moveWp.curve)

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseMove(obj("""{"x":100,"y":200,"waypoints":[[10,20]]}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseMove(obj("""{"x":100}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseMove(obj("""{}"""))
        }

        val scrollDir = CommandValidator.parseScroll(obj("""{"direction":"down","amount":5,"x":500,"y":900}"""))
        assertEquals("down", scrollDir.direction)
        assertEquals(5, scrollDir.amount)
        assertEquals(500, scrollDir.x)

        val scrollDelta = CommandValidator.parseScroll(obj("""{"dx":-2,"dy":4}"""))
        assertEquals(-2, scrollDelta.dx)
        assertEquals(4, scrollDelta.dy)

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseScroll(obj("""{"x":500}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseScroll(obj("""{"direction":"up","amount":150}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseScroll(obj("""{}"""))
        }
    }

    @Test
    fun humanTypePinchSwipeHoldAndComboRepeat_validateCleanly() {
        val sw = CommandValidator.parseSwipe(
            obj("""{"x1":100,"y1":200,"x2":400,"y2":800,"durationMs":300,"holdStartMs":150,"holdEndMs":100,"human":true}"""),
        )
        assertEquals(150L, sw.holdStartMs)
        assertEquals(100L, sw.holdEndMs)
        assertTrue(sw.human)
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseSwipe(obj("""{"x1":1,"y1":2,"x2":3,"y2":4,"durationMs":300,"holdStartMs":30001}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseSwipe(obj("""{"x1":1,"y1":2,"x2":3,"y2":4,"durationMs":20000,"holdStartMs":25000,"holdEndMs":20000}"""))
        }

        val pinch = CommandValidator.parsePinch(obj("""{"x":500,"y":900,"scale":1.5,"human":true}"""))
        assertTrue(pinch.human)

        val ty = CommandValidator.parseType(obj("""{"text":"hello","human":true}"""))
        assertTrue(ty.human)
        assertEquals("auto", ty.mode)
        assertEquals(42L, ty.delayMs)

        val tyPasteHuman = CommandValidator.parseType(obj("""{"text":"hello","mode":"paste","human":true}"""))
        assertEquals(0L, tyPasteHuman.delayMs)

        val comboItems = CommandValidator.parseCombo(
            obj("""{"steps":[{"type":"tap","x":50,"y":60},{"type":"type","text":"gg","human":true,"submit":true},{"type":"swipe","x1":10,"y1":20,"x2":100,"y2":200,"holdStartMs":120,"holdEndMs":80}],"repeat":3}"""),
        )
        assertEquals(9, comboItems.size)
        assertEquals("type", comboItems[1].step.type)
        assertEquals(120L, comboItems[2].step.holdStartMs)

        val burstItems = CommandValidator.parseCombo(obj("""{"x":200,"y":300,"count":2,"intervalMs":20,"repeat":3}"""))
        assertEquals(6, burstItems.size)

        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"wait","durationMs":100}],"repeat":21}"""))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CommandValidator.parseCombo(obj("""{"steps":[{"type":"wait","durationMs":20000}],"repeat":4}"""))
        }
    }
}
