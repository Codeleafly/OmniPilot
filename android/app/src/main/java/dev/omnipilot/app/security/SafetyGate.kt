package dev.omnipilot.app.security

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

class PausedByUserException(
    message: String = "Remote control is paused on the Android device.",
) : IllegalStateException(message)

data class CommandLogEntry(
    val id: String,
    val timestamp: String,
    val summary: String,
    val ok: Boolean,
)

data class PendingActionConfirmation(
    val id: String,
    val actionTitle: String,
    val description: String,
    val deferred: CompletableDeferred<Boolean>,
)

object SafetyGate {
    private val _isPaused = MutableStateFlow(false)
    val isPaused: StateFlow<Boolean> = _isPaused.asStateFlow()

    private val _confirmSensitiveActions = MutableStateFlow(true)
    val confirmSensitiveActions: StateFlow<Boolean> = _confirmSensitiveActions.asStateFlow()

    private val _includeNonInteractiveNodes = MutableStateFlow(false)
    val includeNonInteractiveNodes: StateFlow<Boolean> = _includeNonInteractiveNodes.asStateFlow()

    private val _pendingConfirmation = MutableStateFlow<PendingActionConfirmation?>(null)
    val pendingConfirmation: StateFlow<PendingActionConfirmation?> = _pendingConfirmation.asStateFlow()

    private val _recentLogs = MutableStateFlow<List<CommandLogEntry>>(emptyList())
    val recentLogs: StateFlow<List<CommandLogEntry>> = _recentLogs.asStateFlow()

    private val timeFormat = ThreadLocal.withInitial {
        SimpleDateFormat("HH:mm:ss", Locale.US)
    }

    fun setPaused(paused: Boolean) {
        _isPaused.value = paused
    }

    fun togglePaused(): Boolean {
        val next = !_isPaused.value
        _isPaused.value = next
        return next
    }

    fun setConfirmSensitiveActions(enabled: Boolean) {
        _confirmSensitiveActions.value = enabled
    }

    fun setIncludeNonInteractiveNodes(enabled: Boolean) {
        _includeNonInteractiveNodes.value = enabled
    }

    /**
     * Waits for [durationMs] unless [pausedFlow] becomes `true`, in which case it returns `false`
     * immediately without waiting for the remainder of the delay.
     */
    suspend fun awaitDelayUnlessPaused(
        durationMs: Long,
        pausedFlow: StateFlow<Boolean> = isPaused,
    ): Boolean {
        if (pausedFlow.value) return false
        if (durationMs <= 0L) return true
        return coroutineScope {
            val waiter = async {
                delay(durationMs)
                true
            }
            val watcher = async {
                pausedFlow.first { it }
                false
            }
            val result = select<Boolean> {
                waiter.onAwait { it }
                watcher.onAwait { it }
            }
            waiter.cancel()
            watcher.cancel()
            result
        }
    }

    fun recordLog(summary: String, ok: Boolean) {
        val entry = CommandLogEntry(
            id = UUID.randomUUID().toString(),
            timestamp = timeFormat.get()?.format(Date()) ?: "--:--:--",
            summary = summary,
            ok = ok,
        )
        _recentLogs.update { (listOf(entry) + it).take(25) }
    }

    fun clearLogs() {
        _recentLogs.value = emptyList()
    }

    private val confirmationMutex = Mutex()

    /**
     * Suspends awaiting user confirmation if [confirmSensitiveActions] is enabled.
     * Invokes [onPromptPosted] so the service can post an interactive notification too,
     * and [onPromptDismissed] once completed/timed out.
     */
    suspend fun requestConfirmationIfNeeded(
        actionTitle: String,
        description: String,
        timeoutMs: Long = 25_000L,
        onPromptDismissed: (String) -> Unit = {},
        onPromptPosted: (PendingActionConfirmation) -> Unit = {},
    ): Boolean {
        if (!_confirmSensitiveActions.value) return true

        return confirmationMutex.withLock {
            if (!_confirmSensitiveActions.value) return@withLock true

            val deferred = CompletableDeferred<Boolean>()
            val pending = PendingActionConfirmation(
                id = UUID.randomUUID().toString(),
                actionTitle = actionTitle,
                description = description,
                deferred = deferred,
            )
            _pendingConfirmation.value = pending
            onPromptPosted(pending)

            try {
                withTimeoutOrNull(timeoutMs) { deferred.await() } ?: false
            } finally {
                if (_pendingConfirmation.value?.id == pending.id) {
                    _pendingConfirmation.value = null
                }
                onPromptDismissed(pending.id)
            }
        }
    }

    fun resolveConfirmation(id: String, approved: Boolean) {
        val current = _pendingConfirmation.value
        if (current != null && current.id == id) {
            current.deferred.complete(approved)
            _pendingConfirmation.compareAndSet(current, null)
        }
    }

    fun cancelPendingConfirmation() {
        val current = _pendingConfirmation.value ?: return
        current.deferred.complete(false)
        _pendingConfirmation.compareAndSet(current, null)
    }
}
