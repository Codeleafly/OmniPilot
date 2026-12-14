package dev.omnipilot.app.ui

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.omnipilot.app.BuildConfig
import dev.omnipilot.app.files.StorageStatus
import dev.omnipilot.app.network.ConnectionState
import dev.omnipilot.app.network.ConnectionUiStatus
import dev.omnipilot.app.security.CommandLogEntry

@Composable
fun HomeScreen(
    urlInput: String,
    onUrlChange: (String) -> Unit,
    onPasteUrl: () -> Unit,
    allowInsecureWs: Boolean,
    onAllowInsecureWsChange: (Boolean) -> Unit,
    connectionStatus: ConnectionUiStatus,
    isPaused: Boolean,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit,
    onTogglePause: () -> Unit,
    accessibilityGranted: Boolean,
    onGrantAccessibility: () -> Unit,
    onOpenAppInfo: () -> Unit,
    projectionGranted: Boolean,
    onGrantProjection: () -> Unit,
    storageStatus: StorageStatus,
    onManageStorage: () -> Unit,
    notificationGranted: Boolean,
    onGrantNotification: () -> Unit,
    imeEnabled: Boolean,
    imeActive: Boolean,
    onManageIme: () -> Unit,
    onOpenImeSettings: () -> Unit,
    confirmSensitive: Boolean,
    onConfirmSensitiveChange: (Boolean) -> Unit,
    includeAllNodes: Boolean,
    onIncludeAllNodesChange: (Boolean) -> Unit,
    recentLogs: List<CommandLogEntry>,
) {
    var showRestrictedSheet by remember { mutableStateOf(false) }

    if (showRestrictedSheet) {
        RestrictedSettingsSheet(
            onDismiss = { showRestrictedSheet = false },
            onOpenAppInfo = onOpenAppInfo,
            onOpenAccessibilitySettings = {
                showRestrictedSheet = false
                onGrantAccessibility()
            },
        )
    }

    val isActiveConnection = connectionStatus.state != ConnectionState.DISCONNECTED
    val statusBadgeColor = when {
        isPaused -> PilotAmber
        connectionStatus.state == ConnectionState.CONNECTED -> PilotGreen
        connectionStatus.state == ConnectionState.DISCONNECTED -> PilotTextSecondary
        else -> PilotAccent
    }
    val statusText = when {
        isPaused -> "Paused"
        connectionStatus.state == ConnectionState.CONNECTED -> "Connected"
        connectionStatus.state == ConnectionState.AUTHENTICATING -> "Authenticating"
        connectionStatus.state == ConnectionState.CONNECTING -> "Connecting"
        connectionStatus.state == ConnectionState.RECONNECTING -> "Reconnecting"
        else -> "Disconnected"
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(PilotBackground)
            .systemBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text(
                    text = "OmniPilot",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = PilotTextPrimary,
                )
                Text(
                    text = "v${BuildConfig.VERSION_NAME} (${BuildConfig.FLAVOR_NAME})",
                    style = MaterialTheme.typography.bodySmall,
                    color = PilotTextSecondary,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .clip(RoundedCornerShape(16.dp))
                    .background(PilotSurfaceVariant)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(statusBadgeColor),
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.labelMedium,
                    color = PilotTextPrimary,
                )
            }
        }

        // Connection Card
        SectionCard(title = "CONNECTION") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = urlInput,
                    onValueChange = onUrlChange,
                    modifier = Modifier.weight(1f),
                    label = { Text("Server URL (wss://... or ws://...)") },
                    singleLine = true,
                )
                OutlinedButton(onClick = onPasteUrl) {
                    Text("Paste")
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Checkbox(
                    checked = allowInsecureWs,
                    onCheckedChange = onAllowInsecureWsChange,
                )
                Text(
                    text = "Allow insecure ws:// (VPS IP / local testing)",
                    style = MaterialTheme.typography.bodySmall,
                    color = PilotTextSecondary,
                )
            }

            if (!connectionStatus.errorMessage.isNullOrBlank()) {
                Text(
                    text = connectionStatus.errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = PilotRed,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (isActiveConnection) {
                    Button(
                        onClick = onDisconnect,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = PilotRed),
                    ) {
                        Text("Disconnect", color = Color.White)
                    }
                    OutlinedButton(
                        onClick = onTogglePause,
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(if (isPaused) "Resume Control" else "Pause Control")
                    }
                } else {
                    Button(
                        onClick = onConnect,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Connect")
                    }
                }
            }
        }

        // Permissions Card
        SectionCard(title = "PERMISSIONS STATUS") {
            PermissionRow(
                title = "Accessibility Service",
                subtitle = "UI coordinates, gestures & API 30+ screenshots",
                granted = accessibilityGranted,
                actionLabel = if (accessibilityGranted) "Active" else "Grant",
                onAction = {
                    if (!accessibilityGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        showRestrictedSheet = true
                    } else {
                        onGrantAccessibility()
                    }
                },
            )
            if (!accessibilityGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                TextButton(onClick = { showRestrictedSheet = true }) {
                    Text("Android 13+ Restricted Settings Guide")
                }
            }
            PermissionRow(
                title = "Screen & Internal Audio",
                subtitle = "MediaProjection & AudioPlaybackCapture",
                granted = projectionGranted,
                actionLabel = if (projectionGranted) "Ready" else "Grant",
                onAction = onGrantProjection,
            )
            PermissionRow(
                title = "File Access (${BuildConfig.FLAVOR_NAME})",
                subtitle = storageStatus.summary,
                granted = storageStatus.granted,
                actionLabel = if (storageStatus.granted) "Granted" else "Manage",
                onAction = onManageStorage,
            )
            PermissionRow(
                title = "Persistent Notification",
                subtitle = "On-device kill-switch controls",
                granted = notificationGranted,
                actionLabel = if (notificationGranted) "Granted" else "Grant",
                onAction = onGrantNotification,
            )
            PermissionRow(
                title = "OmniPilot Keyboard (Optional)",
                subtitle = when {
                    imeActive -> "Active — full Ctrl+W & typing in WhatsApp, Chrome & games"
                    imeEnabled -> "Enabled — tap Select to activate OmniPilot Keyboard"
                    else -> "Enable for Ctrl+W & typing in WhatsApp, Chrome & games"
                },
                granted = imeActive,
                actionLabel = when {
                    imeActive -> "Switch"
                    imeEnabled -> "Select"
                    else -> "Enable"
                },
                onAction = onManageIme,
            )
            if (imeEnabled && !imeActive) {
                TextButton(onClick = onOpenImeSettings) {
                    Text("Open Keyboard Settings")
                }
            }
        }

        // Safety & Recent Log Card
        SectionCard(title = "SAFETY & AGENT LOG") {
            ToggleRow(
                label = "Confirm sensitive actions (file writes)",
                checked = confirmSensitive,
                onCheckedChange = onConfirmSensitiveChange,
            )
            ToggleRow(
                label = "Include non-interactive layout nodes",
                checked = includeAllNodes,
                onCheckedChange = onIncludeAllNodesChange,
            )

            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = "Recent Commands",
                style = MaterialTheme.typography.labelMedium,
                color = PilotTextSecondary,
            )
            if (recentLogs.isEmpty()) {
                Text(
                    text = "No remote commands executed yet.",
                    style = MaterialTheme.typography.bodySmall,
                    color = PilotTextSecondary,
                )
            } else {
                recentLogs.take(8).forEach { log ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "${log.timestamp}  ${log.summary}",
                            style = MaterialTheme.typography.bodySmall,
                            fontFamily = FontFamily.Monospace,
                            color = PilotTextPrimary,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = if (log.ok) "[OK]" else "[ERR]",
                            style = MaterialTheme.typography.bodySmall,
                            fontFamily = FontFamily.Monospace,
                            color = if (log.ok) PilotGreen else PilotRed,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionCard(
    title: String,
    content: @Composable () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = PilotSurface),
        shape = RoundedCornerShape(14.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelLarge,
                color = PilotAccent,
                fontWeight = FontWeight.SemiBold,
            )
            content()
        }
    }
}

@Composable
private fun PermissionRow(
    title: String,
    subtitle: String,
    granted: Boolean,
    actionLabel: String,
    onAction: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.weight(1f),
        ) {
            Box(
                modifier = Modifier
                    .size(10.dp)
                    .clip(CircleShape)
                    .background(if (granted) PilotGreen else PilotAmber),
            )
            Spacer(modifier = Modifier.width(10.dp))
            Column {
                Text(title, style = MaterialTheme.typography.bodyMedium, color = PilotTextPrimary)
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = PilotTextSecondary)
            }
        }
        OutlinedButton(onClick = onAction) {
            Text(actionLabel)
        }
    }
}

@Composable
private fun ToggleRow(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = PilotTextPrimary,
            modifier = Modifier.weight(1f),
        )
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}
