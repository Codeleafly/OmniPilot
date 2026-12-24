package dev.omnipilot.app.accessibility

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.annotation.RequiresApi
import dev.omnipilot.app.ime.KeyCodeMapper
import dev.omnipilot.app.protocol.BoundsDto
import dev.omnipilot.app.protocol.UiElementDto
import dev.omnipilot.app.security.PausedByUserException
import dev.omnipilot.app.security.SafetyGate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.text.BreakIterator
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

sealed class KeyFallbackResult {
    data class Executed(val performed: Boolean) : KeyFallbackResult()
    data object Unsupported : KeyFallbackResult()
}

class PilotAccessibilityService : AccessibilityService() {

    companion object {
        private val FALLBACK_SINGLE_KEYS = KeyCodeMapper.GLOBAL_ACTION_KEYS + setOf(
            "ENTER",
            "ESCAPE",
            "TAB",
            "DPAD_UP",
            "DPAD_DOWN",
            "DPAD_LEFT",
            "DPAD_RIGHT",
            "DPAD_CENTER",
        )

        @Volatile
        var instance: PilotAccessibilityService? = null
            private set

        private val _isConnected = MutableStateFlow(false)
        val isConnected: StateFlow<Boolean> = _isConnected.asStateFlow()

        private val _activePackage = MutableStateFlow<String?>(null)
        val activePackage: StateFlow<String?> = _activePackage.asStateFlow()

        internal fun splitUnicodeGraphemes(text: String): List<String> {
            if (text.isEmpty()) return emptyList()
            val iterator = BreakIterator.getCharacterInstance(Locale.ROOT)
            iterator.setText(text)
            val out = ArrayList<String>(text.length)
            var start = iterator.first()
            var end = iterator.next()
            while (end != BreakIterator.DONE) {
                out.add(text.substring(start, end))
                start = end
                end = iterator.next()
            }
            return out
        }
    }

    private val screenshotExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var keepAwakeView: View? = null

    @Volatile
    private var isServiceBound = false

    @Volatile
    private var keepAwakeRequested = false

    @Volatile
    var isKeepAwakeOverlayAttached = false
        private set

    private val overlaySyncRunnable = Runnable {
        applyKeepAwakeOverlayOnMain()
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        isServiceBound = true
        instance = this
        _isConnected.value = true
    }

    override fun onUnbind(intent: Intent?): Boolean {
        isServiceBound = false
        removeKeepAwakeOverlayImmediate()
        if (instance === this) {
            instance = null
        }
        _isConnected.value = false
        return super.onUnbind(intent)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString()
        if (!pkg.isNullOrBlank()) {
            _activePackage.value = pkg
        }
        uiEventSeq.value = uiEventSeq.value + 1L
    }

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        isServiceBound = false
        removeKeepAwakeOverlayImmediate()
        if (instance === this) {
            instance = null
        }
        _isConnected.value = false
        screenshotExecutor.shutdownNow()
        super.onDestroy()
    }

    fun isKeepAwakeOverlayActiveOrPending(): Boolean = isKeepAwakeOverlayAttached || keepAwakeRequested

    fun setKeepAwakeOverlay(enabled: Boolean): Boolean {
        if (enabled && !isServiceBound) {
            keepAwakeRequested = false
            return false
        }
        keepAwakeRequested = enabled
        mainHandler.removeCallbacks(overlaySyncRunnable)
        if (Looper.myLooper() == Looper.getMainLooper()) {
            applyKeepAwakeOverlayOnMain()
        } else {
            mainHandler.post(overlaySyncRunnable)
        }
        return enabled && isKeepAwakeOverlayActiveOrPending()
    }

    private fun applyKeepAwakeOverlayOnMain() {
        val wm = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        if (wm == null) {
            keepAwakeRequested = false
            isKeepAwakeOverlayAttached = false
            return
        }
        if (keepAwakeRequested && isServiceBound) {
            if (keepAwakeView != null) {
                isKeepAwakeOverlayAttached = true
                return
            }
            val view = View(this).apply {
                alpha = 0f
                isClickable = false
                isFocusable = false
            }
            val lp = WindowManager.LayoutParams(
                1,
                1,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                alpha = 0f
                x = 0
                y = 0
            }
            runCatching {
                wm.addView(view, lp)
                keepAwakeView = view
                isKeepAwakeOverlayAttached = true
            }.onFailure {
                keepAwakeView = null
                keepAwakeRequested = false
                isKeepAwakeOverlayAttached = false
            }
        } else {
            val view = keepAwakeView ?: run {
                isKeepAwakeOverlayAttached = false
                return
            }
            runCatching {
                wm.removeViewImmediate(view)
            }
            keepAwakeView = null
            isKeepAwakeOverlayAttached = false
        }
    }

    private fun removeKeepAwakeOverlayImmediate() {
        keepAwakeRequested = false
        mainHandler.removeCallbacks(overlaySyncRunnable)
        if (Looper.myLooper() == Looper.getMainLooper()) {
            applyKeepAwakeOverlayOnMain()
        } else {
            mainHandler.post(overlaySyncRunnable)
        }
    }

    /**
     * Flashes a click-through visual target highlight ring via TYPE_ACCESSIBILITY_OVERLAY
     * (non-focusable, non-touchable, auto-removed after [durationMs]).
     */
    fun showHighlightOverlay(
        x: Int,
        y: Int,
        radius: Int = 36,
        durationMs: Long = 450L,
        colorHex: String = "#22D3EE",
    ): Boolean {
        if (!isServiceBound) return false
        val safeRadius = radius.coerceIn(6, 300)
        val safeDur = durationMs.coerceIn(50L, 5000L)
        val parsedColor = runCatching { Color.parseColor(colorHex) }.getOrDefault(Color.parseColor("#22D3EE"))
        mainHandler.post {
            val wm = getSystemService(Context.WINDOW_SERVICE) as? WindowManager ?: return@post
            val ringView = View(this).apply {
                isClickable = false
                isFocusable = false
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(Color.TRANSPARENT)
                    setStroke(6, parsedColor)
                }
            }
            val size = safeRadius * 2
            val lp = WindowManager.LayoutParams(
                size,
                size,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                this.x = (x - safeRadius).coerceAtLeast(0)
                this.y = (y - safeRadius).coerceAtLeast(0)
            }
            runCatching {
                wm.addView(ringView, lp)
                mainHandler.postDelayed({
                    runCatching { wm.removeViewImmediate(ringView) }
                }, safeDur)
            }
        }
        return true
    }

    fun dumpUiTree(includeAll: Boolean): List<UiElementDto> {
        val root = rootInActiveWindow ?: return emptyList()
        return UiTreeSerializer.serialize(root, includeAll)
    }

    fun getCurrentPackage(): String? {
        return rootInActiveWindow?.packageName?.toString() ?: _activePackage.value
    }

    fun getRootNode(): AccessibilityNodeInfo? = rootInActiveWindow

    val uiEventSeq = MutableStateFlow(0L)

    fun focusNodeAt(x: Int, y: Int): Boolean {
        val root = rootInActiveWindow ?: return false
        val liveNodes = ArrayList<AccessibilityNodeInfo>()
        val rawNodes = ArrayList<RawUiNode>()
        collectNodesForHitTest(root, liveNodes, rawNodes, depth = 0)
        if (rawNodes.isEmpty()) return false
        val ranked = UiTreeSerializer.rankNodeHitsAt(rawNodes, x, y)
        for (idx in ranked) {
            val node = liveNodes[idx]
            if (node.isAccessibilityFocused) return true
            if (node.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)) {
                return true
            }
        }
        return false
    }

    fun ensureEditableFocused(): Boolean {
        val root = rootInActiveWindow ?: return false
        if (findFocusNode(root) != null) return true
        val editable = findFirstEditable(root) ?: return false
        return editable.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
    }

    fun hasFocusedEditable(): Boolean {
        val root = rootInActiveWindow ?: return false
        val inputFocused = runCatching { root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) }.getOrNull()
        if (inputFocused != null && isEditableNode(inputFocused)) return true
        val a11yFocused = runCatching { root.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY) }.getOrNull()
        return a11yFocused != null && isEditableNode(a11yFocused)
    }

    /**
     * Checks whether the currently focused editable node contains (x, y) within a small tolerance.
     * Prevents focus-leak bugs where a previously focused field (e.g. Title) reports focused while
     * tapping a different editable field (e.g. Body).
     */
    fun hasFocusedEditableAt(x: Int, y: Int, tolerancePx: Int = 24): Boolean {
        val root = rootInActiveWindow ?: return false
        val inputFocused = runCatching { root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) }.getOrNull()
        if (inputFocused != null && isEditableNode(inputFocused) && nodeContainsPoint(inputFocused, x, y, tolerancePx)) {
            return true
        }
        val a11yFocused = runCatching { root.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY) }.getOrNull()
        return a11yFocused != null && isEditableNode(a11yFocused) && nodeContainsPoint(a11yFocused, x, y, tolerancePx)
    }

    /**
     * Directly focuses/clicks the smallest visible editable node containing (x, y).
     */
    fun focusEditableAt(x: Int, y: Int, tolerancePx: Int = 24): Boolean {
        val root = rootInActiveWindow ?: return false
        val target = findEditableAt(root, x, y, tolerancePx) ?: return false
        if (target.isFocused && isEditableNode(target)) return true
        val clicked = target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        val focused = target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        target.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
        return clicked || focused
    }

    private fun nodeContainsPoint(node: AccessibilityNodeInfo, x: Int, y: Int, tolerancePx: Int): Boolean {
        val rect = Rect()
        node.getBoundsInScreen(rect)
        if (rect.width() <= 0 || rect.height() <= 0) return false
        return x >= rect.left - tolerancePx &&
            x <= rect.right + tolerancePx &&
            y >= rect.top - tolerancePx &&
            y <= rect.bottom + tolerancePx
    }

    private fun findEditableAt(
        root: AccessibilityNodeInfo,
        x: Int,
        y: Int,
        tolerancePx: Int = 24,
    ): AccessibilityNodeInfo? {
        var best: AccessibilityNodeInfo? = null
        var bestArea = Long.MAX_VALUE
        var visited = 0
        fun walk(node: AccessibilityNodeInfo, depth: Int) {
            if (depth > 60 || visited >= 1500) return
            visited++
            if (!node.isVisibleToUser) return
            if (node.isEnabled && isEditableNode(node) && nodeContainsPoint(node, x, y, tolerancePx)) {
                val rect = Rect()
                node.getBoundsInScreen(rect)
                val area = rect.width().toLong() * rect.height().toLong()
                if (area in 1 until bestArea) {
                    bestArea = area
                    best = node
                }
            }
            for (i in 0 until node.childCount) {
                if (visited >= 1500) break
                val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                walk(child, depth + 1)
            }
        }
        walk(root, 0)
        return best
    }

    fun isWebViewContext(): Boolean {
        val pkg = getCurrentPackage()?.lowercase().orEmpty()
        if (pkg.contains("chrome") ||
            pkg.contains("chromium") ||
            pkg.contains("webview") ||
            pkg.contains("emmx") ||
            pkg.contains("brave") ||
            pkg.contains("opera") ||
            pkg.contains("vivaldi") ||
            pkg.contains("sbrowser") ||
            pkg.contains("kiwi")
        ) {
            return true
        }
        val root = rootInActiveWindow ?: return false
        var visited = 0
        fun hasWebView(node: AccessibilityNodeInfo, depth: Int): Boolean {
            if (depth > 16 || visited >= 120) return false
            visited++
            val cls = node.className?.toString()?.lowercase().orEmpty()
            if (cls.contains("webview")) return true
            for (i in 0 until node.childCount) {
                val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
                if (hasWebView(child, depth + 1)) return true
            }
            return false
        }
        return hasWebView(root, 0)
    }

    private fun isEditableNode(node: AccessibilityNodeInfo): Boolean {
        if (node.isEditable) return true
        val cls = node.className?.toString()?.lowercase().orEmpty()
        return cls.contains("edittext") || cls.contains("textarea")
    }

    fun performKeyFallback(combo: KeyCodeMapper.ParsedKeyCombo, action: String = "press"): KeyFallbackResult {
        if (action != "press") return KeyFallbackResult.Unsupported
        if (combo.tokens.size == 1) {
            val mapped = when (val token = combo.tokens[0]) {
                "UP" -> "DPAD_UP"
                "DOWN" -> "DPAD_DOWN"
                "LEFT" -> "DPAD_LEFT"
                "RIGHT" -> "DPAD_RIGHT"
                else -> token
            }
            return if (mapped in FALLBACK_SINGLE_KEYS) {
                KeyFallbackResult.Executed(performNamedGlobalAction(mapped))
            } else {
                KeyFallbackResult.Unsupported
            }
        }
        if (combo.modifiers.size == 1 && combo.modifiers[0] in setOf("CTRL", "LCTRL", "RCTRL")) {
            val root = rootInActiveWindow ?: return KeyFallbackResult.Executed(false)
            return when (combo.primaryKey) {
                "A" -> {
                    val target = findFocusNode(root) ?: findFirstEditable(root)
                        ?: return KeyFallbackResult.Executed(false)
                    val existing = readExistingNodeText(target)
                    if (existing.isEmpty()) return KeyFallbackResult.Executed(true)
                    val selArgs = Bundle().apply {
                        putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
                        putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, existing.length)
                    }
                    KeyFallbackResult.Executed(target.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selArgs))
                }
                "C" -> {
                    val target = findFocusNode(root)
                        ?: root.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)
                        ?: findFirstEditable(root)
                        ?: return KeyFallbackResult.Executed(false)
                    KeyFallbackResult.Executed(target.performAction(AccessibilityNodeInfo.ACTION_COPY))
                }
                "V" -> {
                    val target = findFocusNode(root) ?: findFirstEditable(root)
                        ?: return KeyFallbackResult.Executed(false)
                    KeyFallbackResult.Executed(target.performAction(AccessibilityNodeInfo.ACTION_PASTE))
                }
                "X" -> {
                    val target = findFocusNode(root) ?: findFirstEditable(root)
                        ?: return KeyFallbackResult.Executed(false)
                    KeyFallbackResult.Executed(target.performAction(AccessibilityNodeInfo.ACTION_CUT))
                }
                else -> KeyFallbackResult.Unsupported
            }
        }
        return KeyFallbackResult.Unsupported
    }

    private fun collectNodesForHitTest(
        node: AccessibilityNodeInfo,
        liveOut: MutableList<AccessibilityNodeInfo>,
        rawOut: MutableList<RawUiNode>,
        depth: Int,
    ) {
        if (depth > 80 || rawOut.size >= 1500) return
        if (!node.isVisibleToUser) return
        val rect = Rect()
        node.getBoundsInScreen(rect)
        liveOut.add(node)
        rawOut.add(
            RawUiNode(
                text = node.text?.toString()?.trim().orEmpty(),
                contentDesc = node.contentDescription?.toString()?.trim().orEmpty(),
                resourceId = node.viewIdResourceName.orEmpty(),
                className = node.className?.toString().orEmpty(),
                bounds = BoundsDto(rect.left, rect.top, rect.right, rect.bottom),
                clickable = node.isClickable,
                longClickable = node.isLongClickable,
                editable = node.isEditable,
                scrollable = node.isScrollable,
                checkable = node.isCheckable,
                checked = node.isChecked,
                focused = node.isFocused,
                enabled = node.isEnabled,
                visibleToUser = true,
            ),
        )
        val count = node.childCount
        for (i in 0 until count) {
            if (rawOut.size >= 1500) break
            val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
            collectNodesForHitTest(child, liveOut, rawOut, depth + 1)
        }
    }

    fun performNamedGlobalAction(key: String): Boolean {
        val normalized = key.uppercase()
        when (normalized) {
            "HOME" -> return performGlobalAction(GLOBAL_ACTION_HOME)
            "BACK" -> return performGlobalAction(GLOBAL_ACTION_BACK)
            "RECENTS" -> return performGlobalAction(GLOBAL_ACTION_RECENTS)
            "NOTIFICATIONS" -> return performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            "QUICK_SETTINGS" -> return performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
            "POWER_DIALOG" -> return performGlobalAction(GLOBAL_ACTION_POWER_DIALOG)
            "LOCK_SCREEN" -> {
                return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
                } else {
                    false
                }
            }
            "TAKE_SCREENSHOT" -> {
                return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT)
                } else {
                    false
                }
            }
            "ENTER" -> return performEnterAction()
            "ESCAPE" -> return performEscapeAction()
            "TAB" -> return moveFocus(NavDirection.NEXT)
            "DPAD_UP" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    performGlobalAction(GLOBAL_ACTION_DPAD_UP)
                ) {
                    return true
                }
                return moveFocus(NavDirection.UP)
            }
            "DPAD_DOWN" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    performGlobalAction(GLOBAL_ACTION_DPAD_DOWN)
                ) {
                    return true
                }
                return moveFocus(NavDirection.DOWN)
            }
            "DPAD_LEFT" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    performGlobalAction(GLOBAL_ACTION_DPAD_LEFT)
                ) {
                    return true
                }
                return moveFocus(NavDirection.LEFT)
            }
            "DPAD_RIGHT" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    performGlobalAction(GLOBAL_ACTION_DPAD_RIGHT)
                ) {
                    return true
                }
                return moveFocus(NavDirection.RIGHT)
            }
            "DPAD_CENTER" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    performGlobalAction(GLOBAL_ACTION_DPAD_CENTER)
                ) {
                    return true
                }
                val root = rootInActiveWindow ?: return false
                val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    ?: root.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)
                    ?: return false
                return focused.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
            else -> return false
        }
    }

    private fun performEnterAction(): Boolean {
        val root = rootInActiveWindow
        val target = findFocusNode(root) ?: root?.let { findFirstEditable(it) }
        if (target != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)) {
                return true
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (performGlobalAction(GLOBAL_ACTION_DPAD_CENTER)) {
                return true
            }
        }
        if (target != null && !target.isEditable && target.isClickable) {
            return target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        }
        return false
    }

    private fun performEscapeAction(): Boolean {
        val root = rootInActiveWindow
        var node = findFocusNode(root) ?: root?.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)
        var hops = 0
        while (node != null && hops++ < 64) {
            if (node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_DISMISS }) {
                if (node.performAction(AccessibilityNodeInfo.ACTION_DISMISS)) return true
            }
            node = node.parent
        }
        return performGlobalAction(GLOBAL_ACTION_BACK)
    }

    private fun moveFocus(direction: NavDirection): Boolean {
        val root = rootInActiveWindow ?: return false
        val rawNodes = mutableListOf<AccessibilityNodeInfo>()
        collectFocusableNodes(root, rawNodes, depth = 0)
        if (rawNodes.isEmpty()) return false

        val focusedInput = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        val focusedA11y = root.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)
        var currentIndex = -1

        val candidates = rawNodes.mapIndexed { idx, node ->
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val isCur = node == focusedInput || node == focusedA11y || node.isFocused || node.isAccessibilityFocused
            if (isCur && currentIndex < 0) {
                currentIndex = idx
            }
            FocusCandidate(
                id = idx,
                left = rect.left,
                top = rect.top,
                right = rect.right,
                bottom = rect.bottom,
                isFocused = isCur,
            )
        }

        val nextIdx = UiNavigator.pickNextFocusIndex(candidates, currentIndex, direction) ?: return false
        val target = rawNodes[nextIdx]
        return target.performAction(AccessibilityNodeInfo.ACTION_FOCUS) ||
            target.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
    }

    private fun collectFocusableNodes(node: AccessibilityNodeInfo, out: MutableList<AccessibilityNodeInfo>, depth: Int) {
        if (depth > 60 || out.size >= 500) return
        if (node.isVisibleToUser && node.isEnabled && (node.isFocusable || node.isClickable)) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (rect.width() > 0 && rect.height() > 0) {
                out.add(node)
            }
        }
        for (i in 0 until node.childCount) {
            if (out.size >= 500) break
            val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
            collectFocusableNodes(child, out, depth + 1)
        }
    }

    suspend fun typeText(
        text: String,
        clear: Boolean,
        submit: Boolean,
        mode: String = "auto",
        delayMs: Long = 0L,
        human: Boolean = false,
        targetX: Int? = null,
        targetY: Int? = null,
    ): Boolean {
        if (SafetyGate.isPaused.value) throw PausedByUserException()

        val hasTargetPoint = targetX != null && targetY != null
        val normalizedMode = mode.lowercase()
        val initialTarget = withContext(Dispatchers.Main) {
            val root = rootInActiveWindow ?: return@withContext null
            val node = if (hasTargetPoint) {
                findEditableAt(root, targetX!!, targetY!!)
                    ?: run {
                        val focused = findFocusNode(root)
                        if (focused != null && nodeContainsPoint(focused, targetX, targetY, 48)) focused else null
                    }
                    ?: return@withContext null
            } else {
                findFocusNode(root) ?: findFirstEditable(root) ?: return@withContext null
            }
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            node
        } ?: return false

        val existingText = withContext(Dispatchers.Main) {
            readExistingNodeText(initialTarget)
        }

        var clearOk = true
        if (clear) {
            clearOk = withContext(Dispatchers.Main) {
                clearNodeText(initialTarget, existingText)
            }
            if (SafetyGate.isPaused.value) throw PausedByUserException()
        }

        val basePrefix = if (clear) "" else existingText
        val applied = when (normalizedMode) {
            "paste" -> {
                if (text.isEmpty()) {
                    clearOk
                } else {
                    withContext(Dispatchers.Main) {
                        pasteIntoNode(initialTarget, text)
                    }
                }
            }
            "step" -> {
                if (text.isEmpty()) {
                    clearOk
                } else {
                    typeStepwise(
                        basePrefix = basePrefix,
                        text = text,
                        delayMs = delayMs.coerceIn(0L, 2_000L),
                        human = human,
                    )
                }
            }
            else -> {
                if (text.isNotEmpty() && (human || delayMs > 0L)) {
                    typeStepwise(
                        basePrefix = basePrefix,
                        text = text,
                        delayMs = delayMs.coerceIn(0L, 2_000L),
                        human = human,
                    )
                } else {
                    val payloadText = basePrefix + text
                    withContext(Dispatchers.Main) {
                        val setOk = setNodeText(initialTarget, payloadText)
                        if (setOk) {
                            true
                        } else if (text.isEmpty()) {
                            clear && clearOk
                        } else {
                            pasteIntoNode(initialTarget, text)
                        }
                    }
                }
            }
        }

        if (applied && submit) {
            delay(30L)
            if (SafetyGate.isPaused.value) throw PausedByUserException()
            withContext(Dispatchers.Main) {
                val refreshedRoot = rootInActiveWindow
                val target = findFocusNode(refreshedRoot) ?: refreshedRoot?.let { findFirstEditable(it) } ?: initialTarget
                val imeSubmitted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
                    target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                if (!imeSubmitted) {
                    performEnterAction()
                }
            }
        }
        return applied
    }

    private suspend fun typeStepwise(
        basePrefix: String,
        text: String,
        delayMs: Long,
        human: Boolean = false,
    ): Boolean {
        if (text.isEmpty()) return true
        val chunks = splitUnicodeGraphemes(text)
        var current = basePrefix
        var usePasteFallback = false

        for ((idx, ch) in chunks.withIndex()) {
            if (SafetyGate.isPaused.value) throw PausedByUserException()
            current += ch
            val stepOk = withContext(Dispatchers.Main) {
                val root = rootInActiveWindow ?: return@withContext false
                val target = findFocusNode(root) ?: findFirstEditable(root) ?: return@withContext false
                if (!usePasteFallback) {
                    val ok = setNodeText(target, current)
                    if (ok) {
                        true
                    } else {
                        usePasteFallback = true
                        pasteIntoNode(target, ch)
                    }
                } else {
                    pasteIntoNode(target, ch)
                }
            }
            if (!stepOk) return false
            if (idx < chunks.lastIndex) {
                val effDelay = GestureEngine.computeHumanTypeStepDelayMs(
                    baseDelayMs = delayMs,
                    currentGrapheme = ch,
                    nextGrapheme = chunks[idx + 1],
                    human = human,
                )
                if (effDelay > 0L) {
                    val keepGoing = SafetyGate.awaitDelayUnlessPaused(effDelay)
                    if (!keepGoing) throw PausedByUserException()
                }
            }
        }
        return true
    }

    private fun readExistingNodeText(node: AccessibilityNodeInfo): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.isShowingHintText) {
            ""
        } else {
            node.text?.toString().orEmpty()
        }
    }

    private fun setNodeText(node: AccessibilityNodeInfo, value: String): Boolean {
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    private fun clearNodeText(node: AccessibilityNodeInfo, existingText: String): Boolean {
        if (setNodeText(node, "")) return true
        if (existingText.isEmpty()) return false
        val selArgs = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, existingText.length)
        }
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selArgs)
        if (node.performAction(AccessibilityNodeInfo.ACTION_CUT)) return true
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
        clipboard.setPrimaryClip(ClipData.newPlainText("omnipilot_clear", ""))
        return node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
    }

    private fun pasteIntoNode(node: AccessibilityNodeInfo, text: String): Boolean {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
        clipboard.setPrimaryClip(ClipData.newPlainText("omnipilot_input", text))
        return node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
    }

    @RequiresApi(Build.VERSION_CODES.R)
    suspend fun captureScreenshotPng(): ByteArray {
        return suspendCancellableCoroutine { cont ->
            try {
                takeScreenshot(
                    Display.DEFAULT_DISPLAY,
                    screenshotExecutor,
                    object : TakeScreenshotCallback {
                        override fun onSuccess(screenshot: ScreenshotResult) {
                            val hwBuffer = screenshot.hardwareBuffer
                            try {
                                val wrapped = Bitmap.wrapHardwareBuffer(hwBuffer, screenshot.colorSpace)
                                    ?: error("Failed to wrap screenshot hardware buffer")
                                val soft = try {
                                    wrapped.copy(Bitmap.Config.ARGB_8888, false)
                                        ?: error("Failed to copy screenshot bitmap")
                                } finally {
                                    wrapped.recycle()
                                }
                                val bytes = try {
                                    ByteArrayOutputStream().use { out ->
                                        soft.compress(Bitmap.CompressFormat.PNG, 100, out)
                                        out.toByteArray()
                                    }
                                } finally {
                                    soft.recycle()
                                }
                                if (cont.isActive) cont.resume(bytes)
                            } catch (t: Throwable) {
                                if (cont.isActive) cont.resumeWithException(t)
                            } finally {
                                hwBuffer.close()
                            }
                        }

                        override fun onFailure(errorCode: Int) {
                            if (cont.isActive) {
                                cont.resumeWithException(
                                    IllegalStateException("AccessibilityService.takeScreenshot failed with code $errorCode"),
                                )
                            }
                        }
                    },
                )
            } catch (e: RejectedExecutionException) {
                if (cont.isActive) {
                    cont.resumeWithException(IllegalStateException("AccessibilityService screenshot executor unavailable.", e))
                }
            }
        }
    }

    private fun findFocusNode(root: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (root == null) return null
        return root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
    }

    private fun findFirstEditable(node: AccessibilityNodeInfo, depth: Int = 0): AccessibilityNodeInfo? {
        if (depth > 40) return null
        if (node.isEditable && node.isEnabled) return node
        for (i in 0 until node.childCount) {
            val child = runCatching { node.getChild(i) }.getOrNull() ?: continue
            val match = findFirstEditable(child, depth + 1)
            if (match != null) return match
        }
        return null
    }
}
