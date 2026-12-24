package dev.omnipilot.app

import dev.omnipilot.app.protocol.BoundsDto
import dev.omnipilot.app.protocol.PointDto
import dev.omnipilot.app.protocol.UiElementDto
import dev.omnipilot.app.service.SuperfastSupport
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class Agent2FeaturesTest {

    @Test
    fun parseDrawStrokesParsesValidBatches() {
        val params = buildJsonObject {
            put(
                "strokes",
                buildJsonArray {
                    add(
                        buildJsonObject {
                            put(
                                "points",
                                buildJsonArray {
                                    add(buildJsonArray { add(kotlinx.serialization.json.JsonPrimitive(10)); add(kotlinx.serialization.json.JsonPrimitive(20)) })
                                    add(buildJsonArray { add(kotlinx.serialization.json.JsonPrimitive(300)); add(kotlinx.serialization.json.JsonPrimitive(400)) })
                                },
                            )
                            put("durationMs", 45)
                        },
                    )
                    add(
                        buildJsonObject {
                            put(
                                "points",
                                buildJsonArray {
                                    add(buildJsonArray { add(kotlinx.serialization.json.JsonPrimitive(50)); add(kotlinx.serialization.json.JsonPrimitive(60)) })
                                },
                            )
                        },
                    )
                },
            )
        }
        val strokes = SuperfastSupport.parseDrawStrokes(params)
        assertEquals(2, strokes.size)
        assertEquals(2, strokes[0].points.size)
        assertEquals(45L, strokes[0].durationMs)
        assertEquals(40L, strokes[1].durationMs)
    }

    @Test(expected = IllegalArgumentException::class)
    fun parseDrawStrokesRejectsEmptyArray() {
        SuperfastSupport.parseDrawStrokes(buildJsonObject { put("strokes", buildJsonArray {}) })
    }

    @Test
    fun observationHashReflectsCheckedFocusedAndEnabledState() {
        val base = UiElementDto(
            index = 0,
            text = "Toggle",
            contentDesc = "",
            resourceId = "id/toggle",
            className = "android.widget.Switch",
            bounds = BoundsDto(0, 0, 100, 50),
            center = PointDto(50, 25),
            clickable = true,
            longClickable = false,
            editable = false,
            scrollable = false,
            checkable = true,
            checked = false,
            focused = false,
            enabled = true,
        )
        val h1 = SuperfastSupport.computeObservationHash("com.example", listOf(base))
        val h2 = SuperfastSupport.computeObservationHash("com.example", listOf(base.copy(checked = true)))
        val h3 = SuperfastSupport.computeObservationHash("com.example", listOf(base.copy(enabled = false)))
        assertTrue(h1.length == 16)
        assertNotEquals(h1, h2)
        assertNotEquals(h1, h3)
    }
}
