package dev.omnipilot.app.service

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.view.accessibility.AccessibilityNodeInfo
import dev.omnipilot.app.protocol.BoundsDto
import dev.omnipilot.app.protocol.GestureStrokeSpec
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
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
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
 * Bridge for attaching/removing the invisible 1x1 TYPE_ACCESSIBILITY_OVERLAY keep-awake window.
 */
interface KeepAwakeOverlayBridge {
    fun setEnabled(enabled: Boolean): Boolean
    fun isAttached(): Boolean
    fun isActiveOrPending(): Boolean
}

/**
 * Pure Kotlin rectangle representation so selector clipping/occlusion logic can be unit tested on JVM.
 */
data class IntRect(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
) {
    val width: Int get() = right - left
    val height: Int get() = bottom - top

    fun isValid(minSize: Int = 4): Boolean = width >= minSize && height >= minSize

    fun center(): PointDto = PointDto((left + right) / 2, (top + bottom) / 2)

    fun intersect(other: IntRect): IntRect? {
        val l = maxOf(left, other.left)
        val t = maxOf(top, other.top)
        val r = minOf(right, other.right)
        val b = minOf(bottom, other.bottom)
        return if (r > l && b > t) IntRect(l, t, r, b) else null
    }

    fun overlaps(other: IntRect): Boolean =
        left < other.right && right > other.left && top < other.bottom && bottom > other.top
}

internal data class SelectorOccluder(
    val rect: IntRect,
    val path: String,
)

internal data class RawSelectorMatch(
    val candidate: SelectorCandidate,
    val rect: IntRect,
    val isExact: Boolean,
    val isDirectLabel: Boolean,
    val path: String,
)

internal data class ResolvedMatchSet(
    val matches: List<SelectorCandidate>,
    val hadOccludedOnly: Boolean,
)

/**
 * Reversible session keep-awake lease manager.
 * Prefers a 1x1 invisible TYPE_ACCESSIBILITY_OVERLAY with FLAG_KEEP_SCREEN_ON (via overlayBridge),
 * holding a safe PARTIAL_WAKE_LOCK only as backup / when Accessibility isn't bound.
 * Never changes system SCREEN_OFF_TIMEOUT and never bypasses a secure lockscreen.
 */
class KeepAwakeManager(
    context: Context,
    private val overlayBridge: KeepAwakeOverlayBridge? = null,
) {
    private val appContext = context.applicationContext
    private val powerManager = appContext.getSystemService(Context.POWER_SERVICE) as PowerManager
    private val keyguardManager = appContext.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var partialWakeLock: PowerManager.WakeLock? = null
    private val refCount = AtomicInteger(0)

    @Volatile
    private var expiresAtMs: Long = 0L

    private val expiryRunnable = Runnable {
        onLeaseExpired()
    }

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

    @Synchronized
    fun syncOverlay() {
        val now = System.currentTimeMillis()
        val active = refCount.get() > 0 && (expiresAtMs == 0L || now < expiresAtMs)
        runCatching {
            overlayBridge?.setEnabled(active)
        }
    }

    private fun renewInternal(durationMs: Long) {
        val now = System.currentTimeMillis()
        expiresAtMs = now + durationMs
        mainHandler.removeCallbacks(expiryRunnable)
        mainHandler.postDelayed(expiryRunnable, durationMs)
        runCatching {
            overlayBridge?.setEnabled(true)
        }
        runCatching {
            val wl = partialWakeLock ?: powerManager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "omnipilot:keep_awake_cpu",
            ).apply {
                setReferenceCounted(false)
            }.also { partialWakeLock = it }
            // Non-reference-counted WakeLock.acquire(timeout) refreshes the deadline atomically.
            wl.acquire(durationMs)
        }
    }

    @Synchronized
    private fun onLeaseExpired() {
        if (expiresAtMs > 0L && System.currentTimeMillis() >= expiresAtMs) {
            releaseAll()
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
        mainHandler.removeCallbacks(expiryRunnable)
        runCatching {
            overlayBridge?.setEnabled(false)
        }
        runCatching {
            partialWakeLock?.let { if (it.isHeld) it.release() }
        }
    }

    @Synchronized
    fun status(): JsonObject {
        val now = System.currentTimeMillis()
        if (refCount.get() > 0 && expiresAtMs > 0L && now >= expiresAtMs) {
            releaseAll()
        }
        val overlayActive = overlayBridge?.let { it.isAttached() || it.isActiveOrPending() } == true
        val wlHeld = partialWakeLock?.isHeld == true
        val notExpired = expiresAtMs == 0L || now < expiresAtMs
        val active = refCount.get() > 0 && notExpired && (overlayActive || wlHeld)
        val mode = when {
            active && overlayActive -> "accessibility_overlay"
            active -> "partial_wakelock"
            else -> "none"
        }
        return buildJsonObject {
            put("active", active)
            put("supported", true)
            put("mode", mode)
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
                .append(el.className).append('|')
                .append(el.center.x).append(',').append(el.center.y).append('|')
                .append(if (el.clickable) '1' else '0')
                .append(if (el.editable) '1' else '0')
                .append(if (el.checked) '1' else '0')
                .append(if (el.focused) '1' else '0')
                .append(if (el.enabled) '1' else '0')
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

    internal fun isSameOrRelatedPath(pathA: String, pathB: String): Boolean {
        if (pathA == pathB) return true
        return pathA.startsWith("$pathB/") || pathB.startsWith("$pathA/")
    }

    internal fun clipToVisibleBounds(nodeRect: IntRect, rootRect: IntRect?, minSize: Int = 4): IntRect? {
        val clipped = if (rootRect != null && rootRect.isValid(minSize = 1)) {
            nodeRect.intersect(rootRect) ?: return null
        } else {
            nodeRect
        }
        return if (clipped.isValid(minSize = minSize)) clipped else null
    }

    internal fun adjustBoundsForOccluders(
        candidateRect: IntRect,
        occluders: List<IntRect>,
        minSize: Int = 4,
    ): IntRect? {
        var current = candidateRect
        for (occ in occluders) {
            if (!current.overlaps(occ)) continue
            current = when {
                occ.top <= current.top && occ.bottom >= current.bottom -> return null
                occ.top > current.top && occ.bottom >= current.bottom ->
                    current.copy(bottom = occ.top)
                occ.top <= current.top && occ.bottom < current.bottom ->
                    current.copy(top = occ.bottom)
                else -> {
                    val aboveHeight = occ.top - current.top
                    val belowHeight = current.bottom - occ.bottom
                    if (aboveHeight >= belowHeight) {
                        current.copy(bottom = occ.top)
                    } else {
                        current.copy(top = occ.bottom)
                    }
                }
            }
            if (!current.isValid(minSize = minSize)) return null
        }
        return current
    }

    internal fun selectBestMatches(
        rawMatches: List<RawSelectorMatch>,
        occluders: List<SelectorOccluder>,
        contains: Boolean,
    ): ResolvedMatchSet {
        if (rawMatches.isEmpty()) return ResolvedMatchSet(emptyList(), hadOccludedOnly = false)

        val exactPool = rawMatches.filter { it.isExact }
        val pool = if (contains) {
            rawMatches
        } else if (exactPool.isNotEmpty()) {
            exactPool
        } else {
            rawMatches
        }

        // Deduplicate wrapper + child matches pointing to the exact same clickable bounds,
        // preferring direct label matches over synthesized child-label matches.
        val deduped = LinkedHashMap<IntRect, RawSelectorMatch>()
        for (m in pool) {
            val prev = deduped[m.rect]
            if (prev == null ||
                (!prev.isExact && m.isExact) ||
                (prev.isExact == m.isExact && !prev.isDirectLabel && m.isDirectLabel)
            ) {
                deduped[m.rect] = m
            }
        }

        val visible = mutableListOf<SelectorCandidate>()
        for (m in deduped.values) {
            val relevant = occluders
                .filter { occ -> !isSameOrRelatedPath(m.path, occ.path) && m.rect.overlaps(occ.rect) }
                .map { it.rect }
            if (relevant.isEmpty()) {
                visible.add(m.candidate.copy(center = m.rect.center()))
            } else {
                val safeRect = adjustBoundsForOccluders(m.rect, relevant, minSize = 4)
                if (safeRect != null) {
                    visible.add(m.candidate.copy(center = safeRect.center()))
                }
            }
        }

        return if (visible.isEmpty() && deduped.isNotEmpty()) {
            ResolvedMatchSet(emptyList(), hadOccludedOnly = true)
        } else {
            ResolvedMatchSet(visible, hadOccludedOnly = false)
        }
    }

    private fun isButtonLikeClass(className: String): Boolean {
        val lc = className.lowercase()
        return lc.endsWith(".button") ||
            lc == "button" ||
            lc.endsWith(".imagebutton") ||
            lc.endsWith(".floatingactionbutton")
    }

    private fun isControlWrapperClass(className: String): Boolean {
        val lc = className.lowercase()
        return lc.contains("radio") ||
            lc.contains("button") ||
            lc.contains("checkbox") ||
            lc.contains("switch") ||
            lc.contains("chip") ||
            lc.contains("tab")
    }

    private fun readTooltipText(node: AccessibilityNodeInfo): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return ""
        return runCatching { node.tooltipText?.toString()?.trim().orEmpty() }.getOrDefault("")
    }

    private fun collectDescendantText(node: AccessibilityNodeInfo, maxDepth: Int = 3, maxNodes: Int = 12): String {
        val parts = mutableListOf<String>()
        var visited = 0
        fun walk(cur: AccessibilityNodeInfo, depth: Int) {
            if (depth > maxDepth || visited >= maxNodes) return
            for (i in 0 until cur.childCount) {
                if (visited >= maxNodes) return
                val child = runCatching { cur.getChild(i) }.getOrNull() ?: continue
                visited++
                if (child.isVisibleToUser) {
                    val ct = child.text?.toString()?.trim().orEmpty()
                    if (ct.isNotBlank()) {
                        parts.add(ct)
                    } else {
                        val cd = child.contentDescription?.toString()?.trim().orEmpty()
                        if (cd.isNotBlank()) parts.add(cd)
                    }
                    walk(child, depth + 1)
                }
            }
        }
        walk(node, 1)
        return parts.distinct().joinToString(" ").trim()
    }

    /**
     * Resolves a semantic selector against the live AccessibilityNodeInfo tree.
     * - Supports tooltipText (API 28+) and shallow child text labels on empty clickable radio/button wrappers.
     * - Clips candidate bounds against the root window bounds (skipping offscreen or < 4px slivers).
     * - Adjusts or skips candidates occluded by unrelated bottom-docked footer buttons.
     * - Climbs to the nearest clickable ancestor so tapping a child label hits its clickable container.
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

        val rootBoundsRaw = Rect()
        root.getBoundsInScreen(rootBoundsRaw)
        val rootRect = IntRect(
            rootBoundsRaw.left,
            rootBoundsRaw.top,
            rootBoundsRaw.right,
            rootBoundsRaw.bottom,
        ).takeIf { it.isValid(minSize = 1) }

        val rawMatches = mutableListOf<RawSelectorMatch>()
        val footerOccluders = mutableListOf<SelectorOccluder>()
        var seq = 0

        fun visit(node: AccessibilityNodeInfo, depth: Int, path: String) {
            if (depth > 80 || seq >= 1500) return
            if (node.isVisibleToUser) {
                val directText = node.text?.toString()?.trim().orEmpty()
                val rawDesc = node.contentDescription?.toString()?.trim().orEmpty()
                val tooltip = readTooltipText(node)
                val r = node.viewIdResourceName.orEmpty()
                val c = node.className?.toString().orEmpty()

                val nodeRectRaw = Rect()
                node.getBoundsInScreen(nodeRectRaw)
                val nodeVisibleRect = clipToVisibleBounds(
                    IntRect(nodeRectRaw.left, nodeRectRaw.top, nodeRectRaw.right, nodeRectRaw.bottom),
                    rootRect,
                    minSize = 4,
                )

                // Track generic bottom-docked clickable buttons (sticky footer / dialog action bars)
                if (rootRect != null && nodeVisibleRect != null && node.isClickable && isButtonLikeClass(c)) {
                    val footerTopThreshold = rootRect.top + (rootRect.height * 0.72).toInt()
                    val maxFooterBtnHeight = (rootRect.height * 0.22).toInt()
                    if (nodeVisibleRect.top >= footerTopThreshold && nodeVisibleRect.height <= maxFooterBtnHeight) {
                        footerOccluders.add(SelectorOccluder(nodeVisibleRect, path))
                    }
                }

                val isWrapper = node.isClickable || node.isCheckable || isControlWrapperClass(c)
                val synthesizedText = if (directText.isBlank() && isWrapper && selector.text != null) {
                    collectDescendantText(node)
                } else {
                    ""
                }
                val t = directText.ifBlank { synthesizedText }
                val d = rawDesc.ifBlank { tooltip }
                val isDirectLabel = directText.isNotBlank() || rawDesc.isNotBlank() || tooltip.isNotBlank()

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
                    var targetPath = path
                    var climb: AccessibilityNodeInfo? = node
                    var climbPath = path
                    var hops = 0
                    while (climb != null && hops < 6) {
                        if (climb.isClickable) {
                            targetNode = climb
                            targetPath = climbPath
                            break
                        }
                        climb = climb.parent
                        climbPath = climbPath.substringBeforeLast('/', missingDelimiterValue = "")
                        hops++
                    }
                    val targetRectRaw = Rect()
                    targetNode.getBoundsInScreen(targetRectRaw)
                    val targetVisibleRect = clipToVisibleBounds(
                        IntRect(targetRectRaw.left, targetRectRaw.top, targetRectRaw.right, targetRectRaw.bottom),
                        rootRect,
                        minSize = 4,
                    )
                    if (targetVisibleRect != null) {
                        seq++
                        val cand = SelectorCandidate(
                            ref = "m$seq",
                            text = t,
                            contentDesc = d,
                            resourceId = r,
                            className = c,
                            center = targetVisibleRect.center(),
                        )
                        rawMatches.add(
                            RawSelectorMatch(
                                candidate = cand,
                                rect = targetVisibleRect,
                                isExact = isExact && !selector.contains,
                                isDirectLabel = isDirectLabel,
                                path = targetPath.ifBlank { path },
                            ),
                        )
                    }
                }
            }
            for (i in 0 until node.childCount) {
                val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                visit(child, depth + 1, "$path/$i")
            }
        }

        visit(root, 0, "0")
        val resolved = selectBestMatches(rawMatches, footerOccluders, selector.contains)
        val matches = resolved.matches
        if (matches.isEmpty()) {
            val reason = if (resolved.hadOccludedOnly) {
                "Matched UI element(s) are occluded by a sticky footer or overlay."
            } else {
                "No UI element matched selector."
            }
            return SelectorResolveResult.NotFound(reason)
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

    /**
     * Parses a `draw` command's `strokes` JSON array into batched GestureStrokeSpec chunks
     * ready for native AccessibilityService dispatch with zero LLM round-trip per stroke.
     */
    fun parseDrawStrokes(params: JsonObject): List<GestureStrokeSpec> {
        val arr = params["strokes"] as? JsonArray
            ?: throw IllegalArgumentException("draw requires non-empty 'strokes' array.")
        if (arr.isEmpty()) throw IllegalArgumentException("draw 'strokes' array must not be empty.")
        if (arr.size > 2000) throw IllegalArgumentException("draw supports at most 2000 strokes per call.")
        val out = ArrayList<GestureStrokeSpec>(arr.size)
        for (raw in arr) {
            val obj = raw as? JsonObject ?: continue
            val ptsArr = obj["points"] as? JsonArray ?: continue
            val pts = ArrayList<List<Float>>(ptsArr.size)
            for (pEl in ptsArr) {
                val pair = pEl as? JsonArray ?: continue
                if (pair.size < 2) continue
                val x = pair[0].jsonPrimitive.floatOrNull ?: continue
                val y = pair[1].jsonPrimitive.floatOrNull ?: continue
                pts.add(listOf(x.coerceIn(0f, 100_000f), y.coerceIn(0f, 100_000f)))
            }
            if (pts.isEmpty()) continue
            val dur = (obj["durationMs"]?.jsonPrimitive?.longOrNull ?: 40L).coerceIn(8L, 10_000L)
            out.add(
                GestureStrokeSpec(
                    points = pts,
                    startMs = 0L,
                    durationMs = dur,
                    smooth = false,
                ),
            )
        }
        return out
    }

    /**
     * Computes a fast strided SHA-1 hash & mean luminance over a cropped PNG region
     * without transferring the full screenshot over WebSocket.
     */
    fun computeRegionHash(
        pngBytes: ByteArray,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
        prevHash: String? = null,
    ): JsonObject {
        val bitmap = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
            ?: throw IllegalStateException("Failed to decode screenshot bitmap for region_hash.")
        try {
            val left = x.coerceIn(0, (bitmap.width - 1).coerceAtLeast(0))
            val top = y.coerceIn(0, (bitmap.height - 1).coerceAtLeast(0))
            val right = (x + w).coerceIn(left + 1, bitmap.width)
            val bottom = (y + h).coerceIn(top + 1, bitmap.height)
            val rw = right - left
            val rh = bottom - top
            val stepX = (rw / 64).coerceAtLeast(1)
            val stepY = (rh / 64).coerceAtLeast(1)
            val md = MessageDigest.getInstance("SHA-1")
            var sumLuma = 0L
            var samples = 0L
            val buf = ByteArray(4)
            var py = top
            while (py < bottom) {
                var px = left
                while (px < right) {
                    val c = bitmap.getPixel(px, py)
                    val r = (c ushr 16) and 0xFF
                    val g = (c ushr 8) and 0xFF
                    val b = c and 0xFF
                    val a = (c ushr 24) and 0xFF
                    buf[0] = r.toByte()
                    buf[1] = g.toByte()
                    buf[2] = b.toByte()
                    buf[3] = a.toByte()
                    md.update(buf)
                    sumLuma += r * 299L + g * 587L + b * 114L
                    samples++
                    px += stepX
                }
                py += stepY
            }
            val hash = md.digest().take(8).joinToString("") { "%02x".format(it) }
            val meanLuma = if (samples > 0L) sumLuma.toDouble() / (samples * 1000.0) else 0.0
            return buildJsonObject {
                put("hash", hash)
                put("width", rw)
                put("height", rh)
                put("samples", samples)
                put("meanLuma", meanLuma)
                if (!prevHash.isNullOrEmpty()) {
                    put("changed", hash != prevHash)
                }
            }
        } finally {
            bitmap.recycle()
        }
    }
}
