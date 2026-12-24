package dev.omnipilot.app

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import dev.omnipilot.app.accessibility.PilotAccessibilityService
import dev.omnipilot.app.capture.ScreenCaptureManager
import dev.omnipilot.app.files.StorageStatus
import dev.omnipilot.app.ime.OmniPilotImeService
import dev.omnipilot.app.security.SafetyGate
import dev.omnipilot.app.service.PilotForegroundService
import dev.omnipilot.app.ui.HomeScreen
import dev.omnipilot.app.ui.OmniPilotTheme

class MainActivity : ComponentActivity() {

    private var urlInput by mutableStateOf("")
    private var allowInsecureWs by mutableStateOf(false)
    private var storageStatusState by mutableStateOf(StorageStatus(false, "Checking..."))
    private var notificationGrantedState by mutableStateOf(true)
    private var imeEnabledState by mutableStateOf(false)
    private var imeSelectedState by mutableStateOf(false)

    private val requestPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        refreshPermissions()
    }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val data = result.data
        if (result.resultCode == RESULT_OK && data != null) {
            PilotForegroundService.sendProjectionGrant(this, result.resultCode, data)
        }
    }

    private val storageLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        PilotForegroundService.storageBridge.onTreeUriGranted(this, result.data)
        refreshPermissions()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("omnipilot_ui", Context.MODE_PRIVATE)
        urlInput = prefs.getString("last_url", "").orEmpty()
        allowInsecureWs = prefs.getBoolean("allow_insecure_ws", false)
        SafetyGate.setConfirmSensitiveActions(prefs.getBoolean("confirm_sensitive", true))
        SafetyGate.setIncludeNonInteractiveNodes(prefs.getBoolean("include_all_nodes", false))
        refreshPermissions()

        setContent {
            OmniPilotTheme {
                val connStatus by PilotForegroundService.connectionStatus.collectAsState()
                val isPaused by SafetyGate.isPaused.collectAsState()
                val keepAwakeMode by PilotForegroundService.keepAwakeMode.collectAsState()
                val accConnected by PilotAccessibilityService.isConnected.collectAsState()
                val imeServiceActive by OmniPilotImeService.isImeActive.collectAsState()
                val projGranted by ScreenCaptureManager.hasProjection.collectAsState()
                val confirmSensitive by SafetyGate.confirmSensitiveActions.collectAsState()
                val includeAllNodes by SafetyGate.includeNonInteractiveNodes.collectAsState()
                val recentLogs by SafetyGate.recentLogs.collectAsState()
                val pendingConfirm by SafetyGate.pendingConfirmation.collectAsState()

                if (pendingConfirm != null) {
                    val confirm = pendingConfirm!!
                    AlertDialog(
                        onDismissRequest = { SafetyGate.resolveConfirmation(confirm.id, false) },
                        shape = RoundedCornerShape(24.dp),
                        icon = {
                            Icon(
                                painter = painterResource(R.drawable.ic_shield),
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                            )
                        },
                        title = { Text("Confirm: ${confirm.actionTitle}") },
                        text = { Text(confirm.description) },
                        confirmButton = {
                            Button(
                                onClick = { SafetyGate.resolveConfirmation(confirm.id, true) },
                                shape = CircleShape,
                            ) {
                                Text("Allow")
                            }
                        },
                        dismissButton = {
                            FilledTonalButton(
                                onClick = { SafetyGate.resolveConfirmation(confirm.id, false) },
                                shape = CircleShape,
                            ) {
                                Text("Deny")
                            }
                        },
                    )
                }

                HomeScreen(
                    urlInput = urlInput,
                    onUrlChange = {
                        urlInput = it
                        prefs.edit().putString("last_url", it).apply()
                    },
                    onPasteUrl = {
                        val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        val pasted = cb.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)
                            ?.coerceToText(this)?.toString()?.trim()
                        if (!pasted.isNullOrEmpty()) {
                            urlInput = pasted
                            prefs.edit().putString("last_url", pasted).apply()
                        }
                    },
                    onClearUrl = {
                        urlInput = ""
                        prefs.edit().putString("last_url", "").apply()
                    },
                    allowInsecureWs = allowInsecureWs,
                    onAllowInsecureWsChange = {
                        allowInsecureWs = it
                        prefs.edit().putBoolean("allow_insecure_ws", it).apply()
                    },
                    connectionStatus = connStatus,
                    isPaused = isPaused,
                    keepAwakeMode = keepAwakeMode,
                    onConnect = {
                        ensureBasePermissions()
                        PilotForegroundService.startConnect(this, urlInput, allowInsecureWs)
                    },
                    onDisconnect = { PilotForegroundService.sendDisconnect(this) },
                    onTogglePause = { PilotForegroundService.sendTogglePause(this) },
                    onDismissError = { PilotForegroundService.clearConnectionError() },
                    accessibilityGranted = accConnected,
                    onGrantAccessibility = {
                        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    },
                    onOpenAppInfo = {
                        startActivity(
                            Intent(
                                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:$packageName"),
                            ),
                        )
                    },
                    projectionGranted = projGranted,
                    onGrantProjection = {
                        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                        projectionLauncher.launch(mgr.createScreenCaptureIntent())
                    },
                    storageStatus = storageStatusState,
                    onManageStorage = {
                        val intent = PilotForegroundService.storageBridge.createPermissionIntent(this)
                        storageLauncher.launch(intent)
                    },
                    notificationGranted = notificationGrantedState,
                    onGrantNotification = { ensureBasePermissions() },
                    imeEnabled = imeEnabledState,
                    imeActive = imeSelectedState || imeServiceActive,
                    onManageIme = {
                        if (!imeEnabledState) {
                            OmniPilotImeService.openImeSettings(this)
                        } else {
                            OmniPilotImeService.showImePicker(this)
                        }
                    },
                    onOpenImeSettings = {
                        OmniPilotImeService.openImeSettings(this)
                    },
                    confirmSensitive = confirmSensitive,
                    onConfirmSensitiveChange = {
                        SafetyGate.setConfirmSensitiveActions(it)
                        prefs.edit().putBoolean("confirm_sensitive", it).apply()
                    },
                    includeAllNodes = includeAllNodes,
                    onIncludeAllNodesChange = {
                        SafetyGate.setIncludeNonInteractiveNodes(it)
                        prefs.edit().putBoolean("include_all_nodes", it).apply()
                    },
                    recentLogs = recentLogs,
                    onClearLogs = { SafetyGate.clearLogs() },
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refreshPermissions()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            refreshPermissions()
        }
    }

    private fun refreshPermissions() {
        storageStatusState = PilotForegroundService.storageBridge.getStatus(this)
        notificationGrantedState = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        imeEnabledState = OmniPilotImeService.isImeEnabled(this)
        imeSelectedState = OmniPilotImeService.isImeSelected(this)
    }

    private fun ensureBasePermissions() {
        val missing = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (missing.isNotEmpty()) {
            requestPermissionLauncher.launch(missing.toTypedArray())
        }
    }
}
