package dev.omnipilot.app

import dev.omnipilot.app.security.SafetyGate
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SafetyGateTest {

    @After
    fun tearDown() {
        SafetyGate.cancelPendingConfirmation()
        SafetyGate.setConfirmSensitiveActions(true)
        SafetyGate.setPaused(false)
    }

    @Test
    fun confirmationMutex_serializesConcurrentRequests() = runTest {
        SafetyGate.setConfirmSensitiveActions(true)
        val seenIds = mutableListOf<String>()

        val first = async {
            SafetyGate.requestConfirmationIfNeeded(
                actionTitle = "Write 1",
                description = "First write",
                timeoutMs = 5_000L,
            ) { pending ->
                seenIds.add(pending.id)
                SafetyGate.resolveConfirmation(pending.id, true)
            }
        }
        val second = async {
            SafetyGate.requestConfirmationIfNeeded(
                actionTitle = "Write 2",
                description = "Second write",
                timeoutMs = 5_000L,
            ) { pending ->
                seenIds.add(pending.id)
                SafetyGate.resolveConfirmation(pending.id, false)
            }
        }

        assertTrue(first.await())
        assertFalse(second.await())
        assertTrue(seenIds.size == 2)
        assertNull(SafetyGate.pendingConfirmation.value)
    }

    @Test
    fun cancelPendingConfirmation_deniesActivePromptImmediately() = runTest {
        SafetyGate.setConfirmSensitiveActions(true)
        var dismissedId: String? = null

        val job = async {
            SafetyGate.requestConfirmationIfNeeded(
                actionTitle = "Write",
                description = "Wait for cancel",
                timeoutMs = 10_000L,
                onPromptDismissed = { dismissedId = it },
            )
        }

        while (SafetyGate.pendingConfirmation.value == null) {
            delay(10)
        }
        val activeId = SafetyGate.pendingConfirmation.value!!.id
        SafetyGate.cancelPendingConfirmation()

        assertFalse(job.await())
        assertTrue(dismissedId == activeId)
    }

    @Test
    fun awaitDelayUnlessPaused_abortsImmediatelyOnPause() = runTest {
        SafetyGate.setPaused(false)
        val waiting = async { SafetyGate.awaitDelayUnlessPaused(10_000L) }
        delay(50L)
        SafetyGate.setPaused(true)
        assertFalse(waiting.await())
        assertTrue(testScheduler.currentTime < 500L)
    }

    @Test
    fun clearLogs_emptiesRecentLogEntries() {
        SafetyGate.clearLogs()
        SafetyGate.recordLog("tap", true)
        SafetyGate.recordLog("type", false)
        assertTrue(SafetyGate.recentLogs.value.size == 2)
        SafetyGate.clearLogs()
        assertTrue(SafetyGate.recentLogs.value.isEmpty())
    }
}
