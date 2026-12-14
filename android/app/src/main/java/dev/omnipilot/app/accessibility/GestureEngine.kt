package dev.omnipilot.app.accessibility

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import dev.omnipilot.app.protocol.GestureSegmentSpec
import dev.omnipilot.app.protocol.GestureStrokeSpec
import dev.omnipilot.app.protocol.JoystickButtonSpec
import dev.omnipilot.app.security.PausedByUserException
import dev.omnipilot.app.security.SafetyGate
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

data class Vec2(
    val x: Float,
    val y: Float,
)

data class StrokeSegment(
    val startX: Float,
    val startY: Float,
    val endX: Float,
    val endY: Float,
)

data class PinchVectors(
    val finger1: StrokeSegment,
    val finger2: StrokeSegment,
)

data class ScrollSwipeVectors(
    val x1: Int,
    val y1: Int,
    val x2: Int,
    val y2: Int,
)

data class PlannedStroke(
    val id: String? = null,
    val continuesFrom: String? = null,
    val points: List<Vec2>,
    val startMs: Long = 0L,
    val durationMs: Long = 300L,
    val smooth: Boolean = false,
    val willContinue: Boolean = false,
    val isQuadraticControl: Boolean = false,
)

object GestureEngine {
    const val MIN_STROKE_DURATION_MS = 1L
    const val MAX_STROKE_DURATION_MS = 60_000L
    const val MAX_STROKES_PER_GESTURE = 10
    const val MAX_SEGMENTS_PER_GESTURE = 20

    fun clampX(x: Float, screenWidth: Int): Float {
        if (!x.isFinite()) return 0f
        val maxX = max(0, screenWidth - 1).toFloat()
        return min(max(0f, x), maxX)
    }

    fun clampY(y: Float, screenHeight: Int): Float {
        if (!y.isFinite()) return 0f
        val maxY = max(0, screenHeight - 1).toFloat()
        return min(max(0f, y), maxY)
    }

    fun clampVec(x: Float, y: Float, screenWidth: Int, screenHeight: Int): Vec2 {
        return Vec2(clampX(x, screenWidth), clampY(y, screenHeight))
    }

    fun computeEffectiveJitter(human: Boolean, jitter: Int?, defaultHumanJitter: Int = 4): Int {
        if (jitter != null) return jitter.coerceIn(0, 200)
        return if (human) defaultHumanJitter else 0
    }

    fun computeJitteredPoint(
        x: Float,
        y: Float,
        jitterPx: Int,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): Vec2 {
        val j = jitterPx.coerceIn(0, 200)
        if (j == 0) return clampVec(x, y, screenWidth, screenHeight)
        val dx = (random.nextFloat() * 2f - 1f) * j
        val dy = (random.nextFloat() * 2f - 1f) * j
        return clampVec(x + dx, y + dy, screenWidth, screenHeight)
    }

    fun computeHumanDuration(
        baseDurationMs: Long,
        human: Boolean,
        random: Random = Random.Default,
    ): Long {
        val clamped = baseDurationMs.coerceIn(MIN_STROKE_DURATION_MS, MAX_STROKE_DURATION_MS)
        if (!human) return clamped
        return if (clamped < 200L) {
            val low = max(25L, (clamped * 0.75).roundToInt().toLong())
            val high = min(180L, (clamped * 1.45).roundToInt().toLong() + 15L)
            if (high <= low) low else random.nextLong(low, high + 1L)
        } else {
            val low = max(100L, (clamped * 0.88).roundToInt().toLong())
            val high = min(MAX_STROKE_DURATION_MS, (clamped * 1.15).roundToInt().toLong())
            if (high <= low) low else random.nextLong(low, high + 1L)
        }
    }

    /**
     * Evaluates a quadratic Bezier curve B(t) = (1-t)^2 P0 + 2(1-t)t P1 + t^2 P2,
     * clamped inside screen bounds.
     */
    fun sampleQuadraticBezier(
        p0: Vec2,
        control: Vec2,
        p2: Vec2,
        steps: Int = 16,
        screenWidth: Int,
        screenHeight: Int,
    ): List<Vec2> {
        val safeSteps = steps.coerceIn(2, 128)
        val out = ArrayList<Vec2>(safeSteps + 1)
        for (i in 0..safeSteps) {
            val t = i.toFloat() / safeSteps
            val inv = 1f - t
            val x = inv * inv * p0.x + 2f * inv * t * control.x + t * t * p2.x
            val y = inv * inv * p0.y + 2f * inv * t * control.y + t * t * p2.y
            out.add(clampVec(x, y, screenWidth, screenHeight))
        }
        return out
    }

    /**
     * Evaluates a smooth Catmull-Rom spline passing through every waypoint in [points],
     * clamped inside screen bounds.
     */
    fun sampleCatmullRom(
        points: List<Vec2>,
        screenWidth: Int,
        screenHeight: Int,
        samplesPerSegment: Int = 8,
    ): List<Vec2> {
        if (points.isEmpty()) return emptyList()
        if (points.size <= 2) {
            return points.map { clampVec(it.x, it.y, screenWidth, screenHeight) }
        }
        val segSamples = samplesPerSegment.coerceIn(2, 32)
        val out = ArrayList<Vec2>((points.size - 1) * segSamples + 1)
        for (i in 0 until points.size - 1) {
            val p0 = if (i == 0) points[0] else points[i - 1]
            val p1 = points[i]
            val p2 = points[i + 1]
            val p3 = if (i + 2 < points.size) points[i + 2] else points.last()

            for (s in 0 until segSamples) {
                val t = s.toFloat() / segSamples
                val t2 = t * t
                val t3 = t2 * t
                val x = 0.5f * (
                    (2f * p1.x) +
                        (-p0.x + p2.x) * t +
                        (2f * p0.x - 5f * p1.x + 4f * p2.x - p3.x) * t2 +
                        (-p0.x + 3f * p1.x - 3f * p2.x + p3.x) * t3
                    )
                val y = 0.5f * (
                    (2f * p1.y) +
                        (-p0.y + p2.y) * t +
                        (2f * p0.y - 5f * p1.y + 4f * p2.y - p3.y) * t2 +
                        (-p0.y + 3f * p1.y - 3f * p2.y + p3.y) * t3
                    )
                out.add(clampVec(x, y, screenWidth, screenHeight))
            }
        }
        out.add(clampVec(points.last().x, points.last().y, screenWidth, screenHeight))
        return out
    }

    /**
     * Computes a swipe stroke with optional human-like micro-jitter, duration variance,
     * and perpendicular quadratic Bezier bow (`curve`).
     */
    fun computeSwipeTrajectory(
        x1: Int,
        y1: Int,
        x2: Int,
        y2: Int,
        durationMs: Long,
        curve: Int?,
        jitter: Int?,
        human: Boolean,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): PlannedStroke {
        require(x1 in 0..100_000 && y1 in 0..100_000 && x2 in 0..100_000 && y2 in 0..100_000) {
            "Swipe coordinates must be in 0..100000."
        }
        require(durationMs in MIN_STROKE_DURATION_MS..MAX_STROKE_DURATION_MS) {
            "Swipe durationMs must be in $MIN_STROKE_DURATION_MS..$MAX_STROKE_DURATION_MS."
        }
        if (curve != null) require(curve in -2_000..2_000) { "Swipe curve must be in -2000..2000." }
        if (jitter != null) require(jitter in 0..200) { "Swipe jitter must be in 0..200." }

        val effJitter = computeEffectiveJitter(human, jitter)
        val start = computeJitteredPoint(x1.toFloat(), y1.toFloat(), effJitter, screenWidth, screenHeight, random)
        val end = computeJitteredPoint(x2.toFloat(), y2.toFloat(), effJitter, screenWidth, screenHeight, random)
        val effDuration = computeHumanDuration(durationMs, human, random)

        val dx = end.x - start.x
        val dy = end.y - start.y
        val dist = hypot(dx, dy)

        val curveOffset: Float = when {
            curve != null -> curve.toFloat()
            human && dist >= 10f -> {
                val sign = if (random.nextBoolean()) 1f else -1f
                val mag = (dist * (0.05f + random.nextFloat() * 0.06f)).coerceIn(10f, 65f)
                sign * mag
            }
            else -> 0f
        }

        if (abs(curveOffset) < 0.5f || dist < 1f) {
            return PlannedStroke(
                points = listOf(start, end),
                startMs = 0L,
                durationMs = effDuration,
            )
        }

        val perpX = -dy / dist
        val perpY = dx / dist
        val tMid = if (human) 0.44f + random.nextFloat() * 0.12f else 0.5f
        val ctrl = clampVec(
            start.x + dx * tMid + perpX * curveOffset,
            start.y + dy * tMid + perpY * curveOffset,
            screenWidth,
            screenHeight,
        )
        return PlannedStroke(
            points = listOf(start, ctrl, end),
            startMs = 0L,
            durationMs = effDuration,
            smooth = true,
            isQuadraticControl = true,
        )
    }

    /**
     * Computes two symmetric diagonal stroke paths around `(centerX, centerY)`.
     * - `scale > 1.0`: fingers move outward (zoom in / pinch open).
     * - `scale < 1.0`: fingers move inward (zoom out / pinch close).
     */
    fun computePinchVectors(
        centerX: Int,
        centerY: Int,
        scale: Double,
        spread: Int,
        screenWidth: Int,
        screenHeight: Int,
    ): PinchVectors {
        require(centerX in 0..100_000 && centerY in 0..100_000) {
            "Pinch center coordinates must be in 0..100000."
        }
        require(scale.isFinite() && scale in 0.05..20.0) {
            "Pinch scale must be a finite number in 0.05..20.0."
        }
        require(spread in 10..10_000) {
            "Pinch spread must be in 10..10000."
        }
        val halfDiagonal = (spread.toDouble() / 2.0) / sqrt(2.0)
        val clampedScale = scale.coerceIn(0.05, 20.0)

        val startHalf: Double
        val endHalf: Double
        if (clampedScale > 1.0) {
            endHalf = max(24.0, halfDiagonal)
            startHalf = min(endHalf - 4.0, max(10.0, endHalf / clampedScale))
        } else if (clampedScale < 1.0) {
            startHalf = max(24.0, halfDiagonal)
            endHalf = min(startHalf - 4.0, max(10.0, startHalf * clampedScale))
        } else {
            startHalf = max(20.0, halfDiagonal)
            endHalf = startHalf
        }

        val cx = centerX.toDouble()
        val cy = centerY.toDouble()

        val f1 = StrokeSegment(
            startX = clampX((cx - startHalf).toFloat(), screenWidth),
            startY = clampY((cy - startHalf).toFloat(), screenHeight),
            endX = clampX((cx - endHalf).toFloat(), screenWidth),
            endY = clampY((cy - endHalf).toFloat(), screenHeight),
        )
        val f2 = StrokeSegment(
            startX = clampX((cx + startHalf).toFloat(), screenWidth),
            startY = clampY((cy + startHalf).toFloat(), screenHeight),
            endX = clampX((cx + endHalf).toFloat(), screenWidth),
            endY = clampY((cy + endHalf).toFloat(), screenHeight),
        )
        return PinchVectors(f1, f2)
    }

    /**
     * Computes two finger strokes for [pinch], adding subtle Bezier curvature,
     * contact stagger, spread variance, and human timing when [human] is true.
     */
    fun computePinchStrokes(
        centerX: Int,
        centerY: Int,
        scale: Double,
        spread: Int,
        durationMs: Long,
        human: Boolean = false,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<PlannedStroke> {
        require(durationMs in 10L..MAX_STROKE_DURATION_MS) {
            "pinch durationMs must be in 10..$MAX_STROKE_DURATION_MS."
        }
        val effCenter = if (human) {
            computeJitteredPoint(centerX.toFloat(), centerY.toFloat(), 4, screenWidth, screenHeight, random)
        } else {
            clampVec(centerX.toFloat(), centerY.toFloat(), screenWidth, screenHeight)
        }
        val effSpread = if (human) {
            (spread * (0.90 + random.nextDouble() * 0.20)).roundToInt().coerceIn(10, 10_000)
        } else {
            spread
        }
        val vectors = computePinchVectors(
            effCenter.x.roundToInt(),
            effCenter.y.roundToInt(),
            scale,
            effSpread,
            screenWidth,
            screenHeight,
        )
        val effDuration = if (human) computeHumanDuration(durationMs, true, random) else durationMs
        val staggerMs = if (human && effDuration >= 40L) random.nextLong(5L, 18L) else 0L
        val d1 = effDuration
        val d2 = max(10L, effDuration - staggerMs)

        fun buildFingerStroke(seg: StrokeSegment, startOffset: Long, dur: Long, bowSign: Float): PlannedStroke {
            val p0 = Vec2(seg.startX, seg.startY)
            val p2 = Vec2(seg.endX, seg.endY)
            if (!human) {
                return PlannedStroke(points = listOf(p0, p2), startMs = startOffset, durationMs = dur)
            }
            val dx = p2.x - p0.x
            val dy = p2.y - p0.y
            val dist = hypot(dx, dy)
            if (dist < 4f) {
                return PlannedStroke(points = listOf(p0, p2), startMs = startOffset, durationMs = dur)
            }
            val perpX = -dy / dist
            val perpY = dx / dist
            val bow = bowSign * (dist * (0.04f + random.nextFloat() * 0.06f)).coerceIn(3f, 28f)
            val tMid = 0.44f + random.nextFloat() * 0.12f
            val ctrl = clampVec(p0.x + dx * tMid + perpX * bow, p0.y + dy * tMid + perpY * bow, screenWidth, screenHeight)
            return PlannedStroke(
                points = listOf(p0, ctrl, p2),
                startMs = startOffset,
                durationMs = dur,
                smooth = true,
                isQuadraticControl = true,
            )
        }

        val flipStart = human && random.nextBoolean()
        val f1Start = if (flipStart) staggerMs else 0L
        val f2Start = if (flipStart) 0L else staggerMs
        val f1Dur = if (flipStart) d2 else d1
        val f2Dur = if (flipStart) d1 else d2
        return listOf(
            buildFingerStroke(vectors.finger1, f1Start, f1Dur, if (random.nextBoolean()) 1f else -1f),
            buildFingerStroke(vectors.finger2, f2Start, f2Dur, if (random.nextBoolean()) 1f else -1f),
        )
    }

    /**
     * Builds segmented strokes for [swipe] supporting optional touch-and-hold phases
     * ([holdStartMs] before drag and [holdEndMs] before lift) using AccessibilityService
     * stroke continuation.
     */
    fun buildSwipeSegments(
        x1: Int,
        y1: Int,
        x2: Int,
        y2: Int,
        durationMs: Long,
        holdStartMs: Long = 0L,
        holdEndMs: Long = 0L,
        curve: Int? = null,
        jitter: Int? = null,
        human: Boolean = false,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<List<PlannedStroke>> {
        require(holdStartMs in 0L..30_000L) { "Swipe holdStartMs must be in 0..30000." }
        require(holdEndMs in 0L..30_000L) { "Swipe holdEndMs must be in 0..30000." }
        require(holdStartMs + durationMs + holdEndMs <= MAX_STROKE_DURATION_MS) {
            "Swipe holdStartMs + durationMs + holdEndMs exceeds ${MAX_STROKE_DURATION_MS}ms."
        }
        val mainStroke = computeSwipeTrajectory(
            x1 = x1,
            y1 = y1,
            x2 = x2,
            y2 = y2,
            durationMs = durationMs,
            curve = curve,
            jitter = jitter,
            human = human,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
            random = random,
        )
        if (holdStartMs <= 0L && holdEndMs <= 0L) {
            return listOf(listOf(mainStroke))
        }
        val effHoldStart = if (holdStartMs > 0L) {
            computeHumanDuration(holdStartMs, human, random).coerceIn(1L, 30_000L)
        } else {
            0L
        }
        val remainingCap = max(1L, MAX_STROKE_DURATION_MS - effHoldStart - mainStroke.durationMs)
        val effHoldEnd = if (holdEndMs > 0L) {
            computeHumanDuration(holdEndMs, human, random).coerceIn(1L, min(30_000L, remainingCap))
        } else {
            0L
        }
        val startPt = mainStroke.points.first()
        val endPt = mainStroke.points.last()
        val segments = ArrayList<List<PlannedStroke>>(3)
        if (effHoldStart > 0L) {
            segments.add(
                listOf(
                    PlannedStroke(
                        id = "drag_start",
                        points = listOf(startPt),
                        startMs = 0L,
                        durationMs = effHoldStart,
                        willContinue = true,
                    ),
                ),
            )
        }
        segments.add(
            listOf(
                mainStroke.copy(
                    id = if (effHoldEnd > 0L) "drag_move" else null,
                    continuesFrom = if (effHoldStart > 0L) "drag_start" else null,
                    willContinue = effHoldEnd > 0L,
                ),
            ),
        )
        if (effHoldEnd > 0L) {
            segments.add(
                listOf(
                    PlannedStroke(
                        continuesFrom = "drag_move",
                        points = listOf(endPt),
                        startMs = 0L,
                        durationMs = effHoldEnd,
                        willContinue = false,
                    ),
                ),
            )
        }
        return segments
    }

    /**
     * Computes realistic inter-keystroke delay in milliseconds, adding natural
     * word/punctuation pauses and slight speedup on repeated identical characters.
     */
    fun computeHumanTypeStepDelayMs(
        baseDelayMs: Long,
        currentGrapheme: String,
        nextGrapheme: String?,
        human: Boolean,
        random: Random = Random.Default,
    ): Long {
        if (!human) return baseDelayMs.coerceIn(0L, 2_000L)
        val base = if (baseDelayMs <= 0L) 42L else baseDelayMs.coerceIn(1L, 2_000L)
        var delay = base * (0.65 + random.nextDouble() * 0.75)
        if (nextGrapheme != null && currentGrapheme == nextGrapheme && currentGrapheme.isNotBlank()) {
            delay *= 0.72
        }
        when (currentGrapheme) {
            " ", "\t" -> delay += 18 + random.nextInt(46)
            ".", ",", "!", "?", ";", ":", "\n" -> delay += 28 + random.nextInt(66)
        }
        val nextFirst = nextGrapheme?.firstOrNull()
        if (nextFirst != null && (nextFirst.isUpperCase() || nextFirst.isDigit())) {
            delay += 8 + random.nextInt(22)
        }
        val capMs = max(1_200L, base * 3L)
        return delay.roundToLong().coerceIn(8L, capMs)
    }

    private fun fitSegment1D(center: Int, delta: Int, maxCoord: Int): Pair<Int, Int> {
        if (delta == 0 || maxCoord <= 0) {
            val clamped = center.coerceIn(0, max(0, maxCoord))
            return clamped to clamped
        }
        var start = center - delta / 2
        var end = start + delta
        val minVal = min(start, end)
        if (minVal < 0) {
            start -= minVal
            end -= minVal
        }
        val maxVal = max(start, end)
        if (maxVal > maxCoord) {
            val shift = maxVal - maxCoord
            start -= shift
            end -= shift
        }
        return start.coerceIn(0, maxCoord) to end.coerceIn(0, maxCoord)
    }

    /**
     * Maps scroll direction (`up`/`down`/`left`/`right` + `amount`) or `dx`/`dy`
     * into touchscreen swipe endpoints centered around `(x, y)` or screen center.
     * Note: scrolling content `down` (`dy > 0`) drags the finger UP (`y2 < y1`).
     */
    fun computeScrollSwipe(
        x: Int?,
        y: Int?,
        direction: String?,
        amount: Int,
        dx: Int?,
        dy: Int?,
        screenWidth: Int,
        screenHeight: Int,
    ): ScrollSwipeVectors? {
        var effDx = dx ?: 0
        var effDy = dy ?: 0
        when (direction) {
            "up" -> {
                effDx = 0
                effDy = -amount.coerceIn(1, 100)
            }
            "down" -> {
                effDx = 0
                effDy = amount.coerceIn(1, 100)
            }
            "left" -> {
                effDx = -amount.coerceIn(1, 100)
                effDy = 0
            }
            "right" -> {
                effDx = amount.coerceIn(1, 100)
                effDy = 0
            }
        }
        if (effDx == 0 && effDy == 0) return null

        val safeW = max(1, screenWidth)
        val safeH = max(1, screenHeight)
        val cx = (x ?: safeW / 2).coerceIn(0, safeW - 1)
        val cy = (y ?: safeH / 2).coerceIn(0, safeH - 1)

        val stepX = (safeW * 0.12).roundToInt().coerceIn(40, 220)
        val stepY = (safeH * 0.11).roundToInt().coerceIn(40, 280)
        val maxSpanX = (safeW * 0.68).roundToInt().coerceAtLeast(min(safeW - 1, 80))
        val maxSpanY = (safeH * 0.68).roundToInt().coerceAtLeast(min(safeH - 1, 80))

        val fingerDeltaX = if (effDx == 0) {
            0
        } else {
            -effDx.sign * (abs(effDx) * stepX).coerceIn(min(safeW - 1, 40), maxSpanX)
        }
        val fingerDeltaY = if (effDy == 0) {
            0
        } else {
            -effDy.sign * (abs(effDy) * stepY).coerceIn(min(safeH - 1, 40), maxSpanY)
        }

        val (x1, x2) = fitSegment1D(cx, fingerDeltaX, safeW - 1)
        val (y1, y2) = fitSegment1D(cy, fingerDeltaY, safeH - 1)
        return ScrollSwipeVectors(x1, y1, x2, y2)
    }

    fun computeMultiTapStrokes(
        points: List<List<Float>>,
        durationMs: Long,
        staggerMs: Long,
        human: Boolean,
        jitter: Int?,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<PlannedStroke> {
        require(points.size in 2..MAX_STROKES_PER_GESTURE) {
            "multi_tap requires 2..$MAX_STROKES_PER_GESTURE points."
        }
        require(durationMs in MIN_STROKE_DURATION_MS..MAX_STROKE_DURATION_MS) {
            "durationMs must be in $MIN_STROKE_DURATION_MS..$MAX_STROKE_DURATION_MS."
        }
        require(staggerMs in 0L..5_000L) { "staggerMs must be in 0..5000." }
        if (jitter != null) require(jitter in 0..200) { "jitter must be in 0..200." }
        val baseDur = durationMs
        require((points.size - 1) * staggerMs + baseDur <= MAX_STROKE_DURATION_MS) {
            "multi_tap total span exceeds ${MAX_STROKE_DURATION_MS}ms."
        }

        val effJitter = computeEffectiveJitter(human, jitter)
        return points.mapIndexed { idx, pt ->
            require(pt.size == 2 && pt[0].isFinite() && pt[1].isFinite() && pt[0] in 0f..100_000f && pt[1] in 0f..100_000f) {
                "Each multi_tap point must be a finite [x, y] pair in 0..100000."
            }
            val pos = computeJitteredPoint(pt[0], pt[1], effJitter, screenWidth, screenHeight, random)
            val humanStagger = if (human && idx > 0) random.nextLong(0L, 15L) else 0L
            val start = (idx * staggerMs + humanStagger).coerceIn(0L, MAX_STROKE_DURATION_MS - 1L)
            val dur = computeHumanDuration(baseDur, human, random)
                .coerceIn(MIN_STROKE_DURATION_MS, MAX_STROKE_DURATION_MS - start)
            PlannedStroke(
                points = listOf(pos),
                startMs = start,
                durationMs = dur,
            )
        }
    }

    fun computeTwoFingerSwipeStrokes(
        x1: Int,
        y1: Int,
        x2: Int,
        y2: Int,
        spacing: Int,
        durationMs: Long,
        human: Boolean,
        jitter: Int?,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<PlannedStroke> {
        require(x1 in 0..100_000 && y1 in 0..100_000 && x2 in 0..100_000 && y2 in 0..100_000) {
            "two_finger_swipe coordinates must be in 0..100000."
        }
        require(spacing in 10..2_000) { "spacing must be in 10..2000." }
        require(durationMs in MIN_STROKE_DURATION_MS..MAX_STROKE_DURATION_MS) {
            "durationMs must be in $MIN_STROKE_DURATION_MS..$MAX_STROKE_DURATION_MS."
        }
        if (jitter != null) require(jitter in 0..200) { "jitter must be in 0..200." }
        val dx = (x2 - x1).toFloat()
        val dy = (y2 - y1).toFloat()
        val len = hypot(dx, dy)
        val perpX = if (len >= 1f) -dy / len else 1f
        val perpY = if (len >= 1f) dx / len else 0f
        val half = spacing / 2f
        val effJitter = computeEffectiveJitter(human, jitter)
        val sharedCurve = if (human && len >= 12f) {
            val sign = if (random.nextBoolean()) 1f else -1f
            (sign * (len * 0.06f).coerceIn(8f, 45f)).roundToInt()
        } else {
            0
        }

        val f1 = computeSwipeTrajectory(
            x1 = (x1 - perpX * half).roundToInt(),
            y1 = (y1 - perpY * half).roundToInt(),
            x2 = (x2 - perpX * half).roundToInt(),
            y2 = (y2 - perpY * half).roundToInt(),
            durationMs = durationMs,
            curve = sharedCurve,
            jitter = effJitter,
            human = human,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
            random = random,
        )
        val f2 = computeSwipeTrajectory(
            x1 = (x1 + perpX * half).roundToInt(),
            y1 = (y1 + perpY * half).roundToInt(),
            x2 = (x2 + perpX * half).roundToInt(),
            y2 = (y2 + perpY * half).roundToInt(),
            durationMs = durationMs,
            curve = sharedCurve,
            jitter = effJitter,
            human = human,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
            random = random,
        ).let {
            if (human) {
                val stagger = random.nextLong(0L, 14L)
                it.copy(
                    startMs = stagger,
                    durationMs = it.durationMs.coerceIn(MIN_STROKE_DURATION_MS, MAX_STROKE_DURATION_MS - stagger),
                )
            } else {
                it
            }
        }
        return listOf(f1, f2)
    }

    fun computeRotateStrokes(
        centerX: Int,
        centerY: Int,
        angleDeg: Double,
        radius: Int,
        startAngleDeg: Double = 0.0,
        durationMs: Long,
        human: Boolean = false,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<PlannedStroke> {
        require(centerX in 0..100_000 && centerY in 0..100_000) {
            "rotate center coordinates must be in 0..100000."
        }
        require(angleDeg.isFinite() && angleDeg != 0.0 && angleDeg in -720.0..720.0) {
            "rotate angle must be non-zero in [-720, 720]."
        }
        require(radius in 10..5_000) { "rotate radius must be in 10..5000." }
        require(startAngleDeg.isFinite() && startAngleDeg in -3_600.0..3_600.0) {
            "startAngle must be finite in [-3600, 3600]."
        }
        require(durationMs in 10L..MAX_STROKE_DURATION_MS) {
            "rotate durationMs must be in 10..$MAX_STROKE_DURATION_MS."
        }

        val steps = (abs(angleDeg) / 6.0).roundToInt().coerceIn(8, 64)
        val startRad = Math.toRadians(startAngleDeg)
        val deltaRad = Math.toRadians(angleDeg)
        val effRadius = if (human) (radius + random.nextInt(-3, 4)).coerceAtLeast(10).toDouble() else radius.toDouble()
        val effDuration = computeHumanDuration(durationMs, human, random).coerceIn(10L, MAX_STROKE_DURATION_MS)

        val finger1Pts = ArrayList<Vec2>(steps + 1)
        val finger2Pts = ArrayList<Vec2>(steps + 1)
        for (i in 0..steps) {
            val theta = startRad + deltaRad * (i.toDouble() / steps)
            val cosT = cos(theta)
            val sinT = sin(theta)
            finger1Pts.add(
                clampVec(
                    (centerX + effRadius * cosT).toFloat(),
                    (centerY + effRadius * sinT).toFloat(),
                    screenWidth,
                    screenHeight,
                ),
            )
            finger2Pts.add(
                clampVec(
                    (centerX - effRadius * cosT).toFloat(),
                    (centerY - effRadius * sinT).toFloat(),
                    screenWidth,
                    screenHeight,
                ),
            )
        }

        return listOf(
            PlannedStroke(points = finger1Pts, startMs = 0L, durationMs = effDuration, smooth = true),
            PlannedStroke(points = finger2Pts, startMs = 0L, durationMs = effDuration, smooth = true),
        )
    }

    /**
     * Computes joystick trajectory points from `(x, y)` using one of:
     * - polar (`angleDeg` where 0=right, 90=up, 180=left, 270=down + `distance`)
     * - delta (`dx`, `dy`)
     * - `waypoints` (`[[wx, wy], ...]`)
     */
    fun computeJoystickPoints(
        x: Int,
        y: Int,
        angleDeg: Double? = null,
        distance: Int? = null,
        dx: Int? = null,
        dy: Int? = null,
        waypoints: List<List<Float>>? = null,
        jitterPx: Int = 0,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<Vec2> {
        require(x in 0..100_000 && y in 0..100_000) { "Joystick origin (x, y) must be in 0..100000." }
        require(jitterPx in 0..200) { "Joystick jitter must be in 0..200." }
        val hasPolar = angleDeg != null || distance != null
        val hasDelta = dx != null || dy != null
        val hasWaypoints = waypoints != null
        val modeCount = (if (hasPolar) 1 else 0) + (if (hasDelta) 1 else 0) + (if (hasWaypoints) 1 else 0)
        require(modeCount == 1) {
            "joystick requires exactly one target mode: (angle + distance), (dx + dy), or waypoints."
        }

        val start = computeJitteredPoint(x.toFloat(), y.toFloat(), jitterPx, screenWidth, screenHeight, random)
        return when {
            hasPolar -> {
                require(angleDeg != null && angleDeg.isFinite() && angleDeg in -3_600.0..3_600.0 && distance != null && distance in 1..5_000) {
                    "Polar joystick requires finite angle in [-3600, 3600] and distance in 1..5000."
                }
                val rad = Math.toRadians(angleDeg)
                val targetX = x + distance * cos(rad)
                val targetY = y - distance * sin(rad)
                val end = computeJitteredPoint(targetX.toFloat(), targetY.toFloat(), jitterPx, screenWidth, screenHeight, random)
                listOf(start, end)
            }
            hasDelta -> {
                require(dx != null && dy != null && dx in -5_000..5_000 && dy in -5_000..5_000) {
                    "Delta joystick requires dx and dy in -5000..5000."
                }
                val end = computeJitteredPoint((x + dx).toFloat(), (y + dy).toFloat(), jitterPx, screenWidth, screenHeight, random)
                listOf(start, end)
            }
            else -> {
                val wps = waypoints!!
                require(wps.size in 1..20) { "joystick waypoints must contain 1..20 points." }
                val pts = ArrayList<Vec2>(wps.size + 1)
                pts.add(start)
                for (wp in wps) {
                    require(wp.size == 2 && wp[0].isFinite() && wp[1].isFinite() && wp[0] in 0f..100_000f && wp[1] in 0f..100_000f) {
                        "Each joystick waypoint must be a finite [x, y] pair in 0..100000."
                    }
                    pts.add(computeJitteredPoint(wp[0], wp[1], jitterPx, screenWidth, screenHeight, random))
                }
                pts
            }
        }
    }

    fun validateJoystickParams(
        x: Int,
        y: Int,
        angleDeg: Double? = null,
        distance: Int? = null,
        dx: Int? = null,
        dy: Int? = null,
        waypoints: List<List<Float>>? = null,
        moveMs: Long? = null,
        holdMs: Long = 500L,
        buttons: List<JoystickButtonSpec> = emptyList(),
        jitter: Int? = null,
    ): Long {
        require(x in 0..100_000 && y in 0..100_000) { "Joystick origin (x, y) must be in 0..100000." }
        if (jitter != null) require(jitter in 0..200) { "Joystick jitter must be in 0..200." }
        val hasPolar = angleDeg != null || distance != null
        val hasDelta = dx != null || dy != null
        val hasWaypoints = waypoints != null
        val modeCount = (if (hasPolar) 1 else 0) + (if (hasDelta) 1 else 0) + (if (hasWaypoints) 1 else 0)
        require(modeCount == 1) {
            "joystick requires exactly one target mode: (angle + distance), (dx + dy), or waypoints."
        }
        when {
            hasPolar -> require(
                angleDeg != null && angleDeg.isFinite() && angleDeg in -3_600.0..3_600.0 &&
                    distance != null && distance in 1..5_000,
            ) { "Polar joystick requires finite angle in [-3600, 3600] and distance in 1..5000." }
            hasDelta -> require(dx != null && dy != null && dx in -5_000..5_000 && dy in -5_000..5_000) {
                "Delta joystick requires dx and dy in -5000..5000."
            }
            else -> {
                val wps = waypoints!!
                require(wps.size in 1..20) { "joystick waypoints must contain 1..20 points." }
                for (wp in wps) {
                    require(wp.size == 2 && wp[0].isFinite() && wp[1].isFinite() && wp[0] in 0f..100_000f && wp[1] in 0f..100_000f) {
                        "Each joystick waypoint must be a finite [x, y] pair in 0..100000."
                    }
                }
            }
        }

        val defaultMoveMs = if (waypoints != null) max(120L, waypoints.size * 80L) else 120L
        val safeMoveMs = moveMs ?: defaultMoveMs
        require(safeMoveMs in 1L..30_000L) { "joystick moveMs must be in 1..30000." }
        require(holdMs in 0L..55_000L) { "joystick holdMs must be in 0..55000." }
        val totalMs = safeMoveMs + holdMs
        require(totalMs <= MAX_STROKE_DURATION_MS) {
            "joystick moveMs + holdMs exceeds ${MAX_STROKE_DURATION_MS}ms."
        }
        require(buttons.size <= 9) { "joystick supports at most 9 concurrent buttons." }
        for ((idx, btn) in buttons.withIndex()) {
            require(btn.x in 0..100_000 && btn.y in 0..100_000) { "Button[$idx] coordinates must be in 0..100000." }
            require(btn.atMs in 0L until MAX_STROKE_DURATION_MS) { "Button[$idx].atMs out of range." }
            require(btn.durationMs in 1L..10_000L) { "Button[$idx].durationMs must be in 1..10000." }
            require(btn.atMs + btn.durationMs <= totalMs) {
                "Button[$idx] end (${btn.atMs + btn.durationMs}ms) exceeds joystick total (${totalMs}ms)."
            }
        }
        return totalMs
    }

    /**
     * Builds 1 or 2 chained gesture segments for a virtual thumbstick move + directional hold,
     * scheduling concurrent right-thumb [buttons] seamlessly across the move and hold segments.
     */
    fun buildJoystickSegments(
        x: Int,
        y: Int,
        angleDeg: Double? = null,
        distance: Int? = null,
        dx: Int? = null,
        dy: Int? = null,
        waypoints: List<List<Float>>? = null,
        moveMs: Long? = null,
        holdMs: Long = 500L,
        buttons: List<JoystickButtonSpec> = emptyList(),
        human: Boolean = false,
        jitter: Int? = null,
        screenWidth: Int,
        screenHeight: Int,
        random: Random = Random.Default,
    ): List<List<PlannedStroke>> {
        val totalMs = validateJoystickParams(
            x = x,
            y = y,
            angleDeg = angleDeg,
            distance = distance,
            dx = dx,
            dy = dy,
            waypoints = waypoints,
            moveMs = moveMs,
            holdMs = holdMs,
            buttons = buttons,
            jitter = jitter,
        )
        val defaultMoveMs = if (waypoints != null) max(120L, waypoints.size * 80L) else 120L
        val safeMoveMs = moveMs ?: defaultMoveMs
        val safeHoldMs = holdMs

        val effJitter = computeEffectiveJitter(human, jitter, defaultHumanJitter = 3)
        val joyPoints = computeJoystickPoints(
            x = x,
            y = y,
            angleDeg = angleDeg,
            distance = distance,
            dx = dx,
            dy = dy,
            waypoints = waypoints,
            jitterPx = effJitter,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
            random = random,
        )

        val btnPlanned = buttons.mapIndexed { idx, btn ->
            val pos = computeJitteredPoint(btn.x.toFloat(), btn.y.toFloat(), effJitter, screenWidth, screenHeight, random)
            Triple(idx, pos, btn)
        }

        if (safeHoldMs == 0L) {
            val seg = mutableListOf(
                PlannedStroke(
                    id = "joy",
                    points = joyPoints,
                    startMs = 0L,
                    durationMs = safeMoveMs,
                    smooth = joyPoints.size >= 3 || human,
                    willContinue = false,
                ),
            )
            for ((_, pos, btn) in btnPlanned) {
                seg.add(
                    PlannedStroke(
                        points = listOf(pos),
                        startMs = btn.atMs,
                        durationMs = btn.durationMs,
                    ),
                )
            }
            return listOf(seg)
        }

        // Segment 1: [0 .. safeMoveMs], thumb moves to directional edge and stays down (`willContinue = true`)
        val seg1 = mutableListOf(
            PlannedStroke(
                id = "joy",
                points = joyPoints,
                startMs = 0L,
                durationMs = safeMoveMs,
                smooth = joyPoints.size >= 3 || human,
                willContinue = true,
            ),
        )
        // Segment 2: [safeMoveMs .. safeMoveMs + safeHoldMs], thumb holds at end point (`continueStroke`)
        val seg2 = mutableListOf(
            PlannedStroke(
                continuesFrom = "joy",
                points = listOf(joyPoints.last()),
                startMs = 0L,
                durationMs = safeHoldMs,
                willContinue = false,
            ),
        )

        for ((idx, pos, btn) in btnPlanned) {
            val bStart = btn.atMs
            val bEnd = btn.atMs + btn.durationMs
            when {
                bEnd <= safeMoveMs -> {
                    seg1.add(PlannedStroke(points = listOf(pos), startMs = bStart, durationMs = btn.durationMs))
                }
                bStart >= safeMoveMs -> {
                    seg2.add(
                        PlannedStroke(
                            points = listOf(pos),
                            startMs = bStart - safeMoveMs,
                            durationMs = btn.durationMs,
                        ),
                    )
                }
                else -> {
                    // Button overlaps the move->hold transition: split seamlessly via continueStroke
                    val btnId = "btn_$idx"
                    seg1.add(
                        PlannedStroke(
                            id = btnId,
                            points = listOf(pos),
                            startMs = bStart,
                            durationMs = (safeMoveMs - bStart).coerceAtLeast(1L),
                            willContinue = true,
                        ),
                    )
                    seg2.add(
                        PlannedStroke(
                            continuesFrom = btnId,
                            points = listOf(pos),
                            startMs = 0L,
                            durationMs = (bEnd - safeMoveMs).coerceAtLeast(1L),
                            willContinue = false,
                        ),
                    )
                }
            }
        }

        return listOf(seg1, seg2)
    }

    fun planGestureStrokes(
        strokes: List<GestureStrokeSpec>,
        screenWidth: Int,
        screenHeight: Int,
        allowContinuations: Boolean = false,
    ): List<PlannedStroke> {
        require(strokes.size in 1..MAX_STROKES_PER_GESTURE) {
            "Gesture supports 1..$MAX_STROKES_PER_GESTURE concurrent strokes."
        }
        return strokes.map { spec ->
            require(spec.points.isNotEmpty() && spec.points.size <= 500) {
                "Each stroke must contain 1..500 [x, y] points."
            }
            if (spec.id != null) {
                require(spec.id.isNotBlank() && spec.id.length <= 64 && spec.id != "__anonymous__") {
                    "Stroke id must be a non-empty string (<= 64 chars)."
                }
            }
            if (spec.continuesFrom != null) {
                require(spec.continuesFrom.isNotBlank() && spec.continuesFrom.length <= 64 && spec.continuesFrom != "__anonymous__") {
                    "Stroke continuesFrom must be a valid stroke id."
                }
            }
            if (!allowContinuations) {
                require(!spec.willContinue && spec.continuesFrom == null) {
                    "willContinue / continuesFrom require multi-segment gesture."
                }
            }
            val pts = spec.points.map { pt ->
                require(pt.size == 2 && pt[0].isFinite() && pt[1].isFinite() && pt[0] in 0f..100_000f && pt[1] in 0f..100_000f) {
                    "Each point must be a finite [x, y] pair in 0..100000."
                }
                clampVec(pt[0], pt[1], screenWidth, screenHeight)
            }
            require(spec.startMs in 0L until MAX_STROKE_DURATION_MS) {
                "Stroke startMs must be in 0..${MAX_STROKE_DURATION_MS - 1}."
            }
            require(spec.durationMs in MIN_STROKE_DURATION_MS..MAX_STROKE_DURATION_MS) {
                "Stroke durationMs must be in $MIN_STROKE_DURATION_MS..$MAX_STROKE_DURATION_MS."
            }
            require(spec.startMs + spec.durationMs <= MAX_STROKE_DURATION_MS) {
                "Stroke startMs + durationMs exceeds ${MAX_STROKE_DURATION_MS}ms."
            }
            PlannedStroke(
                id = spec.id,
                continuesFrom = spec.continuesFrom,
                points = pts,
                startMs = spec.startMs,
                durationMs = spec.durationMs,
                smooth = spec.smooth,
                willContinue = spec.willContinue,
            )
        }
    }

    fun planGestureSegments(
        segments: List<GestureSegmentSpec>,
        screenWidth: Int,
        screenHeight: Int,
    ): List<List<PlannedStroke>> {
        require(segments.size in 1..MAX_SEGMENTS_PER_GESTURE) {
            "Gesture supports 1..$MAX_SEGMENTS_PER_GESTURE segments."
        }
        var prevContinuedIds = emptySet<String>()
        var totalDurationMs = 0L
        val plannedSegments = ArrayList<List<PlannedStroke>>(segments.size)

        for ((sIdx, seg) in segments.withIndex()) {
            val isLast = sIdx == segments.lastIndex
            val planned = planGestureStrokes(seg.strokes, screenWidth, screenHeight, allowContinuations = true)
            val segmentIds = mutableSetOf<String>()
            val nextContinuedIds = mutableSetOf<String>()
            val usedContinuations = mutableSetOf<String>()
            var segMaxEnd = 0L

            for (stroke in planned) {
                segMaxEnd = max(segMaxEnd, stroke.startMs + stroke.durationMs)
                if (stroke.id != null) {
                    require(segmentIds.add(stroke.id)) {
                        "Segment[$sIdx] has duplicate stroke id '${stroke.id}'."
                    }
                }
                if (stroke.continuesFrom != null) {
                    require(sIdx > 0 && stroke.continuesFrom in prevContinuedIds) {
                        "Segment[$sIdx] continuesFrom '${stroke.continuesFrom}' does not match previous segment willContinue id."
                    }
                    require(usedContinuations.add(stroke.continuesFrom)) {
                        "Segment[$sIdx] continues '${stroke.continuesFrom}' more than once."
                    }
                    require(stroke.startMs == 0L) {
                        "Continued stroke '${stroke.continuesFrom}' must have startMs = 0."
                    }
                } else if (
                    sIdx > 0 &&
                    "__anonymous__" in prevContinuedIds &&
                    planned.size == 1 &&
                    stroke.startMs == 0L
                ) {
                    usedContinuations.add("__anonymous__")
                }
                if (stroke.willContinue) {
                    require(!isLast) { "Final gesture segment cannot set willContinue = true." }
                    val key = stroke.id ?: "__anonymous__"
                    require(nextContinuedIds.add(key)) {
                        "Multiple willContinue strokes in Segment[$sIdx] require unique stroke ids."
                    }
                }
            }
            if (sIdx > 0) {
                require(usedContinuations.size == prevContinuedIds.size) {
                    val missing = prevContinuedIds - usedContinuations
                    "Segment[$sIdx] must continue all willContinue strokes from Segment[${sIdx - 1}] (missing: $missing)."
                }
            }
            totalDurationMs += segMaxEnd
            require(totalDurationMs <= MAX_STROKE_DURATION_MS) {
                "Total gesture segments duration exceeds ${MAX_STROKE_DURATION_MS}ms."
            }
            prevContinuedIds = nextContinuedIds
            plannedSegments.add(planned)
        }
        return plannedSegments
    }

    internal data class PreparedStroke(
        val key: String?,
        val continuesKey: String?,
        val rawPoints: List<Vec2>,
        val startMs: Long,
        val durationMs: Long,
        val smooth: Boolean,
        val willContinue: Boolean,
        val isQuadraticControl: Boolean,
        val endVec: Vec2,
    )

    internal interface GestureSegmentAdapter {
        val supportsContinue: Boolean
        suspend fun dispatchSegment(strokes: List<PreparedStroke>, screenWidth: Int, screenHeight: Int): Boolean
        suspend fun releaseActiveContinuations(activeKeys: List<Pair<String, Vec2>>, screenWidth: Int, screenHeight: Int)
    }

    private fun resolveRawPoints(planned: PlannedStroke, forcedStart: Vec2?): List<Vec2> {
        return if (forcedStart != null) {
            val first = planned.points.first()
            if (hypot(first.x - forcedStart.x, first.y - forcedStart.y) > 0.05f) {
                listOf(forcedStart) + planned.points
            } else {
                listOf(forcedStart) + planned.points.drop(1)
            }
        } else {
            planned.points
        }
    }

    private fun buildPathFromRaw(
        rawPoints: List<Vec2>,
        isQuadraticControl: Boolean,
        smooth: Boolean,
        screenWidth: Int,
        screenHeight: Int,
    ): Path {
        val path = Path()
        if (rawPoints.size == 1) {
            path.moveTo(rawPoints[0].x, rawPoints[0].y)
            return path
        }
        if (isQuadraticControl && rawPoints.size == 3) {
            path.moveTo(rawPoints[0].x, rawPoints[0].y)
            path.quadTo(rawPoints[1].x, rawPoints[1].y, rawPoints[2].x, rawPoints[2].y)
            return path
        }
        if (smooth && rawPoints.size >= 3) {
            val sampled = sampleCatmullRom(rawPoints, screenWidth, screenHeight, samplesPerSegment = 8)
            path.moveTo(sampled[0].x, sampled[0].y)
            for (i in 1 until sampled.size - 1) {
                val midX = (sampled[i].x + sampled[i + 1].x) / 2f
                val midY = (sampled[i].y + sampled[i + 1].y) / 2f
                path.quadTo(sampled[i].x, sampled[i].y, midX, midY)
            }
            path.lineTo(sampled.last().x, sampled.last().y)
            return path
        }
        path.moveTo(rawPoints[0].x, rawPoints[0].y)
        for (i in 1 until rawPoints.size) {
            path.lineTo(rawPoints[i].x, rawPoints[i].y)
        }
        return path
    }

    private class AndroidGestureSegmentAdapter(
        private val service: AccessibilityService,
    ) : GestureSegmentAdapter {
        private val liveStrokes = LinkedHashMap<String, GestureDescription.StrokeDescription>()

        override val supportsContinue: Boolean
            get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

        override suspend fun dispatchSegment(
            strokes: List<PreparedStroke>,
            screenWidth: Int,
            screenHeight: Int,
        ): Boolean {
            val sysMax = runCatching { GestureDescription.getMaxStrokeCount() }.getOrDefault(MAX_STROKES_PER_GESTURE)
            val effectiveMax = if (sysMax > 0) min(MAX_STROKES_PER_GESTURE, sysMax) else MAX_STROKES_PER_GESTURE
            require(strokes.size in 1..effectiveMax) {
                "Segment stroke count (${strokes.size}) exceeds max ($effectiveMax)."
            }

            val builder = GestureDescription.Builder()
            val consumedKeys = mutableSetOf<String>()
            val nextStrokes = LinkedHashMap<String, GestureDescription.StrokeDescription>()

            for (prep in strokes) {
                val path = buildPathFromRaw(
                    rawPoints = prep.rawPoints,
                    isQuadraticControl = prep.isQuadraticControl,
                    smooth = prep.smooth,
                    screenWidth = screenWidth,
                    screenHeight = screenHeight,
                )
                val prevStroke = prep.continuesKey?.let { key ->
                    liveStrokes[key]
                        ?: throw IllegalArgumentException("Missing previous StrokeDescription for key='$key'.")
                }
                val stroke = if (prevStroke != null && supportsContinue) {
                    consumedKeys.add(prep.continuesKey!!)
                    prevStroke.continueStroke(path, 0L, prep.durationMs, prep.willContinue)
                } else if (prep.willContinue && supportsContinue) {
                    GestureDescription.StrokeDescription(path, prep.startMs, prep.durationMs, true)
                } else {
                    GestureDescription.StrokeDescription(path, prep.startMs, prep.durationMs)
                }
                builder.addStroke(stroke)
                if (prep.willContinue && prep.key != null) {
                    nextStrokes[prep.key] = stroke
                }
            }

            val ok = dispatch(service, builder.build())
            if (ok) {
                for (k in consumedKeys) {
                    liveStrokes.remove(k)
                }
                liveStrokes.putAll(nextStrokes)
            }
            return ok
        }

        override suspend fun releaseActiveContinuations(
            activeKeys: List<Pair<String, Vec2>>,
            screenWidth: Int,
            screenHeight: Int,
        ) {
            if (!supportsContinue || activeKeys.isEmpty()) {
                liveStrokes.clear()
                return
            }
            val builder = GestureDescription.Builder()
            var added = 0
            for ((key, endVec) in activeKeys) {
                if (added >= MAX_STROKES_PER_GESTURE) break
                val prevStroke = liveStrokes.remove(key) ?: continue
                val releasePath = Path().apply {
                    moveTo(clampX(endVec.x, screenWidth), clampY(endVec.y, screenHeight))
                }
                builder.addStroke(prevStroke.continueStroke(releasePath, 0L, 1L, false))
                added += 1
            }
            liveStrokes.clear()
            if (added > 0) {
                withTimeoutOrNull(1_500L) {
                    dispatch(service, builder.build())
                }
            }
        }
    }

    internal suspend fun dispatchSegmentsWithAdapter(
        adapter: GestureSegmentAdapter,
        segments: List<List<PlannedStroke>>,
        screenWidth: Int,
        screenHeight: Int,
        isPaused: () -> Boolean = { SafetyGate.isPaused.value },
    ): Boolean {
        val activeContinued = LinkedHashMap<String, Vec2>()

        try {
            for ((segIdx, segment) in segments.withIndex()) {
                if (isPaused()) throw PausedByUserException()
                require(segment.size in 1..MAX_STROKES_PER_GESTURE) {
                    "Segment[$segIdx] must contain 1..$MAX_STROKES_PER_GESTURE strokes."
                }

                val prepared = ArrayList<PreparedStroke>(segment.size)
                for (planned in segment) {
                    val useWillContinue = planned.willContinue && segIdx < segments.lastIndex && adapter.supportsContinue
                    val continuesKey: String? = when {
                        planned.continuesFrom != null -> {
                            val k = "id:${planned.continuesFrom}"
                            require(k in activeContinued) {
                                "Missing previous stroke for continuesFrom='${planned.continuesFrom}'."
                            }
                            k
                        }
                        segIdx > 0 && planned.startMs == 0L && segment.size == 1 && "__anonymous__" in activeContinued ->
                            "__anonymous__"
                        else -> null
                    }
                    val forcedStart = continuesKey?.let { activeContinued[it] }
                    val rawPoints = resolveRawPoints(planned, forcedStart)
                    val endVec = clampVec(rawPoints.last().x, rawPoints.last().y, screenWidth, screenHeight)
                    val safeStart = if (continuesKey != null) 0L else planned.startMs.coerceIn(0L, MAX_STROKE_DURATION_MS - 1L)
                    val safeDuration = planned.durationMs.coerceIn(MIN_STROKE_DURATION_MS, MAX_STROKE_DURATION_MS - safeStart)
                    val ownKey = if (useWillContinue) {
                        planned.id?.let { "id:$it" } ?: "__anonymous__"
                    } else {
                        null
                    }
                    prepared.add(
                        PreparedStroke(
                            key = ownKey,
                            continuesKey = continuesKey,
                            rawPoints = rawPoints,
                            startMs = safeStart,
                            durationMs = safeDuration,
                            smooth = planned.smooth,
                            willContinue = useWillContinue,
                            isQuadraticControl = planned.isQuadraticControl,
                            endVec = endVec,
                        ),
                    )
                }

                val dispatched = adapter.dispatchSegment(prepared, screenWidth, screenHeight)
                if (!dispatched) return false

                for (prep in prepared) {
                    if (prep.continuesKey != null) {
                        activeContinued.remove(prep.continuesKey)
                    }
                    if (prep.willContinue && prep.key != null) {
                        activeContinued[prep.key] = prep.endVec
                    }
                }
                if (isPaused()) throw PausedByUserException()
            }
            return true
        } finally {
            if (activeContinued.isNotEmpty()) {
                val toRelease = activeContinued.entries.map { it.key to it.value }
                activeContinued.clear()
                withContext(NonCancellable) {
                    runCatching {
                        adapter.releaseActiveContinuations(toRelease, screenWidth, screenHeight)
                    }
                }
            }
        }
    }

    suspend fun dispatchPlannedSegments(
        service: AccessibilityService,
        segments: List<List<PlannedStroke>>,
        screenWidth: Int,
        screenHeight: Int,
        isPaused: () -> Boolean = { SafetyGate.isPaused.value },
    ): Boolean {
        return dispatchSegmentsWithAdapter(
            adapter = AndroidGestureSegmentAdapter(service),
            segments = segments,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
            isPaused = isPaused,
        )
    }

    suspend fun tap(
        service: AccessibilityService,
        x: Int,
        y: Int,
        durationMs: Long,
        screenWidth: Int,
        screenHeight: Int,
        human: Boolean = false,
        jitter: Int? = null,
    ): Boolean {
        require(x in 0..100_000 && y in 0..100_000) { "Tap coordinates must be in 0..100000." }
        require(durationMs in MIN_STROKE_DURATION_MS..MAX_STROKE_DURATION_MS) {
            "Tap durationMs must be in $MIN_STROKE_DURATION_MS..$MAX_STROKE_DURATION_MS."
        }
        if (jitter != null) require(jitter in 0..200) { "Tap jitter must be in 0..200." }
        val effJitter = computeEffectiveJitter(human, jitter)
        val pos = computeJitteredPoint(x.toFloat(), y.toFloat(), effJitter, screenWidth, screenHeight)
        val effDuration = computeHumanDuration(durationMs, human)
        return dispatchPlannedSegments(
            service = service,
            segments = listOf(listOf(PlannedStroke(points = listOf(pos), startMs = 0L, durationMs = effDuration))),
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
    }

    suspend fun click(
        service: AccessibilityService,
        x: Int,
        y: Int,
        button: String = "left",
        clicks: Int = 1,
        durationMs: Long = 50L,
        screenWidth: Int,
        screenHeight: Int,
        human: Boolean = false,
        jitter: Int? = null,
        random: Random = Random.Default,
    ): Boolean {
        val count = clicks.coerceIn(1, 5)
        val effDur = if (button == "right") max(durationMs, 600L) else durationMs
        for (i in 0 until count) {
            if (SafetyGate.isPaused.value) throw PausedByUserException()
            val ok = tap(service, x, y, effDur, screenWidth, screenHeight, human, jitter)
            if (!ok) return false
            if (i < count - 1) {
                val gapMs = if (human) random.nextLong(50L, 90L) else 65L
                if (!SafetyGate.awaitDelayUnlessPaused(gapMs)) throw PausedByUserException()
            }
        }
        return true
    }

    suspend fun scroll(
        service: AccessibilityService,
        x: Int?,
        y: Int?,
        direction: String?,
        amount: Int,
        dx: Int?,
        dy: Int?,
        durationMs: Long,
        screenWidth: Int,
        screenHeight: Int,
        human: Boolean = false,
    ): Boolean {
        val vec = computeScrollSwipe(x, y, direction, amount, dx, dy, screenWidth, screenHeight)
            ?: return true
        val effDur = durationMs.coerceIn(50L, MAX_STROKE_DURATION_MS)
        return swipe(
            service = service,
            x1 = vec.x1,
            y1 = vec.y1,
            x2 = vec.x2,
            y2 = vec.y2,
            durationMs = effDur,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
            human = human,
        )
    }

    suspend fun swipe(
        service: AccessibilityService,
        x1: Int,
        y1: Int,
        x2: Int,
        y2: Int,
        durationMs: Long,
        screenWidth: Int,
        screenHeight: Int,
        human: Boolean = false,
        curve: Int? = null,
        jitter: Int? = null,
        holdStartMs: Long = 0L,
        holdEndMs: Long = 0L,
    ): Boolean {
        val segments = buildSwipeSegments(
            x1 = x1,
            y1 = y1,
            x2 = x2,
            y2 = y2,
            durationMs = durationMs,
            holdStartMs = holdStartMs,
            holdEndMs = holdEndMs,
            curve = curve,
            jitter = jitter,
            human = human,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
        return dispatchPlannedSegments(
            service = service,
            segments = segments,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
    }

    suspend fun pinch(
        service: AccessibilityService,
        centerX: Int,
        centerY: Int,
        scale: Double,
        spread: Int,
        durationMs: Long,
        screenWidth: Int,
        screenHeight: Int,
        human: Boolean = false,
    ): Boolean {
        val strokes = computePinchStrokes(
            centerX = centerX,
            centerY = centerY,
            scale = scale,
            spread = spread,
            durationMs = durationMs,
            human = human,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
        return dispatchPlannedSegments(service, listOf(strokes), screenWidth, screenHeight)
    }

    suspend fun multiTap(
        service: AccessibilityService,
        points: List<List<Float>>,
        durationMs: Long,
        staggerMs: Long,
        human: Boolean,
        jitter: Int?,
        screenWidth: Int,
        screenHeight: Int,
    ): Boolean {
        val strokes = computeMultiTapStrokes(
            points = points,
            durationMs = durationMs,
            staggerMs = staggerMs,
            human = human,
            jitter = jitter,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
        return dispatchPlannedSegments(service, listOf(strokes), screenWidth, screenHeight)
    }

    suspend fun twoFingerSwipe(
        service: AccessibilityService,
        x1: Int,
        y1: Int,
        x2: Int,
        y2: Int,
        spacing: Int,
        durationMs: Long,
        human: Boolean,
        jitter: Int?,
        screenWidth: Int,
        screenHeight: Int,
    ): Boolean {
        val strokes = computeTwoFingerSwipeStrokes(
            x1 = x1,
            y1 = y1,
            x2 = x2,
            y2 = y2,
            spacing = spacing,
            durationMs = durationMs,
            human = human,
            jitter = jitter,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
        return dispatchPlannedSegments(service, listOf(strokes), screenWidth, screenHeight)
    }

    suspend fun rotate(
        service: AccessibilityService,
        centerX: Int,
        centerY: Int,
        angleDeg: Double,
        radius: Int,
        startAngleDeg: Double,
        durationMs: Long,
        human: Boolean,
        screenWidth: Int,
        screenHeight: Int,
    ): Boolean {
        val strokes = computeRotateStrokes(
            centerX = centerX,
            centerY = centerY,
            angleDeg = angleDeg,
            radius = radius,
            startAngleDeg = startAngleDeg,
            durationMs = durationMs,
            human = human,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
        return dispatchPlannedSegments(service, listOf(strokes), screenWidth, screenHeight)
    }

    suspend fun joystick(
        service: AccessibilityService,
        x: Int,
        y: Int,
        angleDeg: Double? = null,
        distance: Int? = null,
        dx: Int? = null,
        dy: Int? = null,
        waypoints: List<List<Float>>? = null,
        moveMs: Long? = null,
        holdMs: Long = 500L,
        buttons: List<JoystickButtonSpec> = emptyList(),
        human: Boolean = false,
        jitter: Int? = null,
        screenWidth: Int,
        screenHeight: Int,
    ): Boolean {
        val segments = buildJoystickSegments(
            x = x,
            y = y,
            angleDeg = angleDeg,
            distance = distance,
            dx = dx,
            dy = dy,
            waypoints = waypoints,
            moveMs = moveMs,
            holdMs = holdMs,
            buttons = buttons,
            human = human,
            jitter = jitter,
            screenWidth = screenWidth,
            screenHeight = screenHeight,
        )
        return dispatchPlannedSegments(service, segments, screenWidth, screenHeight)
    }

    suspend fun customGesture(
        service: AccessibilityService,
        strokes: List<GestureStrokeSpec>,
        screenWidth: Int,
        screenHeight: Int,
    ): Boolean {
        val planned = planGestureStrokes(strokes, screenWidth, screenHeight, allowContinuations = false)
        return dispatchPlannedSegments(service, listOf(planned), screenWidth, screenHeight)
    }

    suspend fun customGestureSegments(
        service: AccessibilityService,
        segments: List<GestureSegmentSpec>,
        screenWidth: Int,
        screenHeight: Int,
    ): Boolean {
        val planned = planGestureSegments(segments, screenWidth, screenHeight)
        return dispatchPlannedSegments(service, planned, screenWidth, screenHeight)
    }

    private suspend fun dispatch(service: AccessibilityService, gesture: GestureDescription): Boolean {
        return suspendCancellableCoroutine { cont ->
            val ok = service.dispatchGesture(
                gesture,
                object : AccessibilityService.GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(true)
                    }

                    override fun onCancelled(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(false)
                    }
                },
                null,
            )
            if (!ok && cont.isActive) {
                cont.resume(false)
            }
        }
    }
}
