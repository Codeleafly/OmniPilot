package dev.omnipilot.app.service

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.PowerManager
import android.view.accessibility.AccessibilityNodeInfo
import dev.omnipilot.app.protocol.BoundsDto
import dev.omnipilot.app.protocol.PointDto
import dev.omnipilot.app.protocol.ProtocolJson
import dev.omnipilot.app.protocol.UiElementDto
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.time.Instant
import java.util.LinkedHashMap
import java.util.concurrent.atomic.AtomicInteger

data class SelectorSpec(
    val text: String? = null,
    val contentDesc: String? = null,
    val resourceId: String? = null,
    val className: String? = null,
    val ref: String? = null,
    val nth: Int? = null,
    val contains: Boolean = false,
)

data class SelectorCandidate(
    val ref: String,
    val text: String,
    val contentDesc: String,
    val resourceId: String,
    val className: String,
    val center: PointDto,
)

sealed class SelectorResolveResult {
    data class Matched(val center: PointDto, val label: String, val ref: String) : SelectorResolveResult()
    data class Ambiguous(val candidates: List<SelectorCandidate>) : SelectorResolveResult()
    data class NotFound(val reason: String) : SelectorResolveResult()
}

data class CachedActionRecord(
    val actionId: String,
    val status: String,
    val data: JsonElement? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
    val timestamp: String = Instant.now().toString(),
    val storedAtMs: Long = System.currentTimeMillis(),
)

/**
 * Bounded LRU+TTL cache for idempotent actionId replay (max 128 entries, 5 min TTL).
 */
class ActionIdCache(
    private val maxEntries: Int = 128,
    private val ttlMs: Long = 5 * 60 * 1000L,
) {
    private val map = LinkedHashMap<String, CachedActionRecord>(maxEntries, 0.75f, true)

    @Synchronized
    fun get(actionId: String?): CachedActionRecord? {
        if (actionId.isNullOrBlank()) return null
        pruneLocked()
        return map[actionId]
    }

    @Synchronized
    fun put(record: CachedActionRecord) {
        if (record.actionId.isBlank()) return
        map[record.actionId] = record
        pruneLocked()
    }

    @Synchronized
    private fun pruneLocked() {
        val now = System.currentTimeMillis()
        val iter = map.entries.iterator()
        while (iter.hasNext()) {
            val e = iter.next()
            if (now - e.value.storedAtMs > ttlMs) iter.remove()
        }
        while (map.size > maxEntries) {
            val eldest = map.entries.iterator()
            if (eldest.hasNext()) {
                eldest.next()
                eldest.remove()
            } else {
                break
            }
        }
    }
}

/**
 * Reversible session WakeLock lease manager.
 * Never changes system SCREEN_OFF_TIMEOUT and never bypasses a secure lockscreen.
 */
class KeepAwakeManager(context: Context) {
    private val appContext = context.applicationContext
    private val powerManager = appContext.getSystemService(Context.POWER_SERVICE) as PowerManager
    private val keyguardManager = appContext.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager

    private var wakeLock: PowerManager.WakeLock? = null
    private val refCount = AtomicInteger(0)
    @Volatile
    private var expiresAtMs: Long = 0L

    fun isScreenOn(): Boolean = runCatching { powerManager.isInteractive }.getOrDefault(true)

    fun isKeyguardLocked(): Boolean = runCatching { keyguardManager.isKeyguardLocked }.getOrDefault(false)

    @Synchronized
    fun acquire(timeoutMin: Int = 10): JsonObject {
        val cappedMin = timeoutMin.coerceIn(1, 15)
        val durationMs = cappedMin * 60_000L
        refCount.incrementAndGet()
        renewInternal(durationMs)
        return status()
    }

    @Synchronized
    fun renewIfActive(timeoutMin: Int = 10) {
        if (refCount.get() <= 0) return
        val cappedMin = timeoutMin.coerceIn(1, 15)
        renewInternal(cappedMin * 60_000L)
    }

    @Suppress("DEPRECATION")
    private fun renewInternal(durationMs: Long) {
        runCatching {
            val wl = wakeLock ?: powerManager.newWakeLock(
                PowerManager.SCREEN_DIM_WAKE_LOCK or PowerManager.ON_AFTER_RELEASE,
                "omnipilot:keep_awake",
            ).apply {
                setReferenceCounted(false)
            }.also { wakeLock = it }
            if (wl.isHeld) {
                wl.release()
            }
            wl.acquire(durationMs)
            expiresAtMs = System.currentTimeMillis() + durationMs
        }
    }

    @Synchronized
    fun release(): JsonObject {
        val next = (refCount.decrementAndGet()).coerceAtLeast(0)
        refCount.set(next)
        if (next == 0) {
            releaseAll()
        }
        return status()
    }

    @Synchronized
    fun releaseAll() {
        refCount.set(0)
        expiresAtMs = 0L
        runCatching {
            wakeLock?.let { if (it.isHeld) it.release() }
        }
    }

    @Synchronized
    fun status(): JsonObject {
        val now = System.currentTimeMillis()
        val active = refCount.get() > 0 && wakeLock?.isHeld == true && (expiresAtMs == 0L || now < expiresAtMs)
        if (!active && refCount.get() > 0 && expiresAtMs > 0L && now >= expiresAtMs) {
            refCount.set(0)
            expiresAtMs = 0L
        }
        return buildJsonObject {
            put("active", active)
            put("supported", true)
            put("leaseCount", refCount.get())
            if (active && expiresAtMs > 0L) {
                put("expiresAt", Instant.ofEpochMilli(expiresAtMs).toString())
            }
        }
    }
}

object SuperfastSupport {

    fun optSelector(params: JsonObject): SelectorSpec? {
        val el = params["selector"] ?: return null
        if (el is JsonNull || el !is JsonObject) return null
        val text = (el["text"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val desc = (el["contentDesc"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val resId = (el["resourceId"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val cls = (el["className"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val ref = (el["ref"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        val nth = (el["nth"] as? kotlinx.serialization.json.JsonPrimitive)?.intOrNull
        val contains = (el["contains"] as? kotlinx.serialization.json.JsonPrimitive)?.booleanOrNull ?: false
        if (text == null && desc == null && resId == null && cls == null && ref == null) return null
        return SelectorSpec(text, desc, resId, cls, ref, nth, contains)
    }

    fun optActionId(params: JsonObject): String? {
        val p = params["actionId"] as? kotlinx.serialization.json.JsonPrimitive ?: return null
        if (!p.isString) return null
        return p.content.trim().takeIf { it.isNotEmpty() && it.length <= 128 }
    }

    fun computeObservationHash(activePackage: String, elements: List<UiElementDto>): String {
        val sb = StringBuilder(activePackage)
        for (el in elements) {
            sb.append('\n')
                .append(el.text).append('|')
                .append(el.contentDesc).append('|')
                .append(el.resourceId).append('|')
                .append(el.center.x).append(',').append(el.center.y).append('|')
                .append(if (el.clickable) '1' else '0')
                .append(if (el.editable) '1' else '0')
        }
        val digest = MessageDigest.getInstance("SHA-1").digest(sb.toString().toByteArray(Charsets.UTF_8))
        return digest.take(8).joinToString("") { "%02x".format(it) }
    }

    fun buildCompactElementsJson(
        elements: List<UiElementDto>,
        maxElements: Int = 200,
        compact: Boolean = true,
        interactiveOnly: Boolean = false,
    ): Pair<JsonArray, Map<String, PointDto>> {
        val filtered = elements.filter { el ->
            when {
                interactiveOnly -> el.clickable || el.longClickable || el.editable || el.scrollable || el.checkable
                !compact -> true
                else -> el.clickable || el.longClickable || el.editable || el.scrollable || el.checkable ||
                    el.focused || el.text.isNotBlank() || el.contentDesc.isNotBlank()
            }
        }
        val capped = filtered.take(maxElements.coerceIn(1, 500))
        val refMap = HashMap<String, PointDto>(capped.size)
        val arr = buildJsonArray {
            capped.forEachIndexed { idx, el ->
                val ref = "e${idx + 1}"
                refMap[ref] = el.center
                add(
                    buildJsonObject {
                        put("ref", ref)
                        if (el.text.isNotBlank()) put("text", el.text)
                        if (el.contentDesc.isNotBlank()) put("contentDesc", el.contentDesc)
                        if (el.resourceId.isNotBlank()) put("resourceId", el.resourceId)
                        if (el.className.isNotBlank()) put("className", el.className)
                        put("bounds", ProtocolJson.json.encodeToJsonElement(el.bounds))
                        put("center", ProtocolJson.json.encodeToJsonElement(el.center))
                        if (el.clickable) put("clickable", true)
                        if (el.editable) put("editable", true)
                        if (el.scrollable) put("scrollable", true)
                        if (el.checked) put("checked", true)
                        if (!el.enabled) put("enabled", false)
                    },
                )
            }
        }
        return arr to refMap
    }

    /**
     * Resolves a semantic selector against the live AccessibilityNodeInfo tree.
     * Climbs to the nearest clickable ancestor so tapping a child label hits its clickable container!
     */
    fun resolveSelectorOnTree(
        root: AccessibilityNodeInfo?,
        selector: SelectorSpec,
        cachedRefs: Map<String, PointDto>,
    ): SelectorResolveResult {
        selector.ref?.let { ref ->
            val pt = cachedRefs[ref]
            return if (pt != null) {
                SelectorResolveResult.Matched(pt, ref, ref)
            } else {
                SelectorResolveResult.NotFound("Cached ref '$ref' not found; run observe first.")
            }
        }
        if (root == null) return SelectorResolveResult.NotFound("No active accessibility window root.")

        val exact = mutableListOf<SelectorCandidate>()
        val partial = mutableListOf<SelectorCandidate>()
        var seq = 0

        fun visit(node: AccessibilityNodeInfo, depth: Int) {
            if (depth > 80 || seq >= 1500) return
            if (node.isVisibleToUser) {
                val t = node.text?.toString()?.trim().orEmpty()
                val d = node.contentDescription?.toString()?.trim().orEmpty()
                val r = node.viewIdResourceName.orEmpty()
                val c = node.className?.toString().orEmpty()

                var isExact = true
                var isContains = true
                selector.text?.let { want ->
                    val w = want.trim().lowercase()
                    val g = t.lowercase()
                    if (g != w) isExact = false
                    if (!g.contains(w)) isContains = false
                }
                selector.contentDesc?.let { want ->
                    val w = want.trim().lowercase()
                    val g = d.lowercase()
                    if (g != w) isExact = false
                    if (!g.contains(w)) isContains = false
                }
                selector.resourceId?.let { want ->
                    val w = want.trim().lowercase()
                    val g = r.lowercase()
                    if (g != w && !g.endsWith("/$w")) isExact = false
                    if (!g.contains(w)) isContains = false
                }
                selector.className?.let { want ->
                    val w = want.trim().lowercase()
                    val g = c.lowercase()
                    if (g != w && !g.endsWith(".$w")) isExact = false
                    if (!g.contains(w)) isContains = false
                }

                if ((isExact && !selector.contains) || isContains) {
                    // Climb to nearest clickable ancestor if this node is non-clickable
                    var targetNode: AccessibilityNodeInfo = node
                    var climb: AccessibilityNodeInfo? = node
                    var hops = 0
                    while (climb != null && hops < 6) {
                        if (climb.isClickable) {
                            targetNode = climb
                            break
                        }
                        climb = climb.parent
                        hops++
                    }
                    val rect = Rect()
                    targetNode.getBoundsInScreen(rect)
                    if (rect.width() > 0 && rect.height() > 0) {
                        seq++
                        val cand = SelectorCandidate(
                            ref = "m$seq",
                            text = t,
                            contentDesc = d,
                            resourceId = r,
                            className = c,
                            center = PointDto((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2),
                        )
                        if (isExact && !selector.contains) exact.add(cand) else partial.add(cand)
                    }
                }
            }
            for (i in 0 until node.childCount) {
                val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                visit(child, depth + 1)
            }
        }

        visit(root, 0)
        val matches = if (selector.contains) partial else if (exact.isNotEmpty()) exact else partial
        if (matches.isEmpty()) {
            return SelectorResolveResult.NotFound("No UI element matched selector.")
        }
        selector.nth?.let { idx ->
            return if (idx in matches.indices) {
                val m = matches[idx]
                SelectorResolveResult.Matched(m.center, m.text.ifBlank { m.contentDesc }, m.ref)
            } else {
                SelectorResolveResult.NotFound("Selector matched ${matches.size} element(s), nth=$idx out of range.")
            }
        }
        if (matches.size > 1) {
            return SelectorResolveResult.Ambiguous(matches.take(12))
        }
        val m = matches.first()
        return SelectorResolveResult.Matched(m.center, m.text.ifBlank { m.contentDesc }, m.ref)
    }

    fun matchesWaitConditions(
        activePackage: String,
        elements: List<UiElementDto>,
        params: JsonObject,
    ): Boolean {
        fun str(k: String): String? =
            (params[k] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }

        str("packageName")?.let {
            if (!activePackage.equals(it, ignoreCase = true)) return false
        }
        str("text")?.let { q ->
            if (elements.none { it.text.equals(q, ignoreCase = true) }) return false
        }
        str("textContains")?.let { q ->
            if (elements.none { it.text.contains(q, ignoreCase = true) }) return false
        }
        str("textGone")?.let { q ->
            if (elements.any { it.text.contains(q, ignoreCase = true) }) return false
        }
        str("contentDesc")?.let { q ->
            if (elements.none { it.contentDesc.equals(q, ignoreCase = true) }) return false
        }
        str("contentDescContains")?.let { q ->
            if (elements.none { it.contentDesc.contains(q, ignoreCase = true) }) return false
        }
        str("contentDescGone")?.let { q ->
            if (elements.any { it.contentDesc.contains(q, ignoreCase = true) }) return false
        }
        str("resourceId")?.let { q ->
            if (elements.none { it.resourceId.equals(q, ignoreCase = true) || it.resourceId.endsWith("/$q", ignoreCase = true) }) return false
        }
        str("className")?.let { q ->
            if (elements.none { it.className.equals(q, ignoreCase = true) || it.className.endsWith(".$q", ignoreCase = true) }) return false
        }
        return true
    }

    data class TransformedImage(
        val bytes: ByteArray,
        val mime: String,
        val transform: JsonObject?,
    )

    fun transformScreenshot(
        pngBytes: ByteArray,
        maxWidth: Int?,
        quality: Int?,
        format: String?,
        crop: Rect?,
    ): TransformedImage {
        val wantFormat = (format ?: "png").lowercase()
        if (maxWidth == null && wantFormat == "png" && crop == null) {
            return TransformedImage(pngBytes, "image/png", null)
        }
        var bitmap = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
            ?: return TransformedImage(pngBytes, "image/png", null)

        var offsetX = 0
        var offsetY = 0
        if (crop != null) {
            val safeX = crop.left.coerceIn(0, (bitmap.width - 1).coerceAtLeast(0))
            val safeY = crop.top.coerceIn(0, (bitmap.height - 1).coerceAtLeast(0))
            val safeW = crop.width().coerceIn(1, (bitmap.width - safeX).coerceAtLeast(1))
            val safeH = crop.height().coerceIn(1, (bitmap.height - safeY).coerceAtLeast(1))
            offsetX = safeX
            offsetY = safeY
            val cropped = Bitmap.createBitmap(bitmap, safeX, safeY, safeW, safeH)
            if (cropped !== bitmap) bitmap.recycle()
            bitmap = cropped
        }

        var scale = 1.0
        if (maxWidth != null && bitmap.width > maxWidth) {
            scale = maxWidth.toDouble() / bitmap.width.toDouble()
            val dstH = (bitmap.height * scale).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(bitmap, maxWidth, dstH, true)
            if (scaled !== bitmap) bitmap.recycle()
            bitmap = scaled
        }

        val outStream = ByteArrayOutputStream()
        val mime: String
        val fmtEnum = if (wantFormat == "jpeg") {
            mime = "image/jpeg"
            Bitmap.CompressFormat.JPEG
        } else {
            mime = "image/png"
            Bitmap.CompressFormat.PNG
        }
        val q = (quality ?: if (wantFormat == "jpeg") 80 else 100).coerceIn(1, 100)
        bitmap.compress(fmtEnum, q, outStream)
        val finalW = bitmap.width
        val finalH = bitmap.height
        bitmap.recycle()

        val transform = buildJsonObject {
            put("scale", scale)
            put("offsetX", offsetX)
            put("offsetY", offsetY)
            put("width", finalW)
            put("height", finalH)
            put("format", wantFormat)
            if (crop != null) {
                put(
                    "crop",
                    buildJsonObject {
                        put("x", crop.left)
                        put("y", crop.top)
                        put("w", crop.width())
                        put("h", crop.height())
                    },
                )
            }
        }
        return TransformedImage(outStream.toByteArray(), mime, transform)
    }

    /**
     * Stitches frame series into a single contact-sheet grid bitmap with frame index badges.
     */
    fun buildContactSheet(framePngList: List<ByteArray>, format: String = "jpeg", quality: Int = 78): TransformedImage? {
        if (framePngList.isEmpty()) return null
        val bitmaps = framePngList.mapNotNull { BitmapFactory.decodeByteArray(it, 0, it.size) }
        if (bitmaps.isEmpty()) return null
        val cols = kotlin.math.ceil(kotlin.math.sqrt(bitmaps.size.toDouble())).toInt().coerceAtLeast(1)
        val rows = kotlin.math.ceil(bitmaps.size.toDouble() / cols).toInt().coerceAtLeast(1)
        val cellW = (320).coerceAtMost(bitmaps[0].width)
        val cellH = (cellW * bitmaps[0].height / bitmaps[0].width.coerceAtLeast(1)).coerceAtLeast(1)
        val sheet = Bitmap.createBitmap(cols * cellW, rows * cellH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(sheet)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.WHITE
            textSize = 24f
        }
        val bgPaint = Paint().apply {
            color = android.graphics.Color.argb(170, 0, 0, 0)
        }
        bitmaps.forEachIndexed { idx, bm ->
            val r = idx / cols
            val c = idx % cols
            val scaled = Bitmap.createScaledBitmap(bm, cellW, cellH, true)
            canvas.drawBitmap(scaled, (c * cellW).toFloat(), (r * cellH).toFloat(), null)
            canvas.drawRect((c * cellW + 4).toFloat(), (r * cellH + 4).toFloat(), (c * cellW + 44).toFloat(), (r * cellH + 34).toFloat(), bgPaint)
            canvas.drawText("${idx + 1}", (c * cellW + 14).toFloat(), (r * cellH + 28).toFloat(), paint)
            if (scaled !== bm) scaled.recycle()
            bm.recycle()
        }
        val out = ByteArrayOutputStream()
        val isJpeg = format.lowercase() == "jpeg"
        sheet.compress(if (isJpeg) Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG, quality.coerceIn(1, 100), out)
        val sw = sheet.width
        val sh = sheet.height
        sheet.recycle()
        return TransformedImage(
            bytes = out.toByteArray(),
            mime = if (isJpeg) "image/jpeg" else "image/png",
            transform = buildJsonObject {
                put("width", sw)
                put("height", sh)
                put("format", if (isJpeg) "jpeg" else "png")
                put("contactSheet", true)
                put("cols", cols)
                put("rows", rows)
                put("frameCount", bitmaps.size)
            },
        )
    }
}
