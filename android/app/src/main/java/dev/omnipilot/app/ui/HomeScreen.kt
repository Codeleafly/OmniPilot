package dev.omnipilot.app.ui

import android.os.Build
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnipilot.app.BuildConfig
import dev.omnipilot.app.R
import dev.omnipilot.app.files.StorageStatus
import dev.omnipilot.app.network.ConnectionState
import dev.omnipilot.app.network.ConnectionUiStatus
import dev.omnipilot.app.security.CommandLogEntry
import java.util.Locale

private enum class UrlSchemeState {
    EMPTY,
    SECURE_WSS,
    INSECURE_WS,
    INVALID,
}

private fun classifyUrl(raw: String): UrlSchemeState {
    val trimmed = raw.trim().lowercase(Locale.US)
    if (trimmed.isEmpty()) return UrlSchemeState.EMPTY
    return when {
        trimmed.startsWith("wss://") -> UrlSchemeState.SECURE_WSS
        trimmed.startsWith("ws://") -> UrlSchemeState.INSECURE_WS
        trimmed.startsWith("https://") -> UrlSchemeState.SECURE_WSS
        trimmed.startsWith("http://") -> UrlSchemeState.INSECURE_WS
        else -> UrlSchemeState.INVALID
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HomeScreen(
    urlInput: String,
    onUrlChange: (String) -> Unit,
    onPasteUrl: () -> Unit,
    onClearUrl: () -> Unit,
    allowInsecureWs: Boolean,
    onAllowInsecureWsChange: (Boolean) -> Unit,
    connectionStatus: ConnectionUiStatus,
    isPaused: Boolean,
    keepAwakeMode: String,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit,
    onTogglePause: () -> Unit,
    onDismissError: () -> Unit,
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
    onClearLogs: () -> Unit,
) {
    var showRestrictedSheet by remember { mutableStateOf(false) }
    var securityExpanded by remember { mutableStateOf(false) }

    val colors = MaterialTheme.colorScheme
    val semantic = LocalPilotSemanticColors.current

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
    val isTransitioning = connectionStatus.state == ConnectionState.CONNECTING ||
        connectionStatus.state == ConnectionState.AUTHENTICATING ||
        connectionStatus.state == ConnectionState.RECONNECTING

    val statusColor by animateColorAsState(
        targetValue = when {
            isPaused -> semantic.warning
            connectionStatus.state == ConnectionState.CONNECTED -> semantic.success
            isTransitioning -> colors.primary
            else -> colors.onSurfaceVariant
        },
        animationSpec = tween(260),
        label = "statusColor",
    )
    val statusContainerColor by animateColorAsState(
        targetValue = when {
            isPaused -> semantic.warningContainer
            connectionStatus.state == ConnectionState.CONNECTED -> semantic.successContainer
            isTransitioning -> colors.primaryContainer
            else -> colors.surfaceContainerHigh
        },
        animationSpec = tween(260),
        label = "statusContainer",
    )
    val statusTitle = when {
        isPaused -> "Paused"
        connectionStatus.state == ConnectionState.CONNECTED -> "Connected"
        connectionStatus.state == ConnectionState.AUTHENTICATING -> "Authenticating…"
        connectionStatus.state == ConnectionState.CONNECTING -> "Connecting…"
        connectionStatus.state == ConnectionState.RECONNECTING -> "Reconnecting…"
        else -> "Disconnected"
    }
    val statusSubtitle = when {
        isPaused -> "Remote control blocked on-device"
        connectionStatus.state == ConnectionState.CONNECTED -> connectionStatus.host?.let { "Paired with $it" }
            ?: "Bridge session is live"
        connectionStatus.state == ConnectionState.AUTHENTICATING -> "Verifying HMAC-SHA256 challenge"
        connectionStatus.state == ConnectionState.CONNECTING -> connectionStatus.host ?: "Opening WebSocket"
        connectionStatus.state == ConnectionState.RECONNECTING -> "Retrying connection automatically"
        else -> "Ready to pair with CLI or MCP"
    }

    val urlState = remember(urlInput) { classifyUrl(urlInput) }
    val readyCount = listOf(
        accessibilityGranted,
        projectionGranted,
        storageStatus.granted,
        notificationGranted,
        imeActive,
    ).count { it }
    val totalChecks = 5
    val readinessProgress by animateFloatAsState(
        targetValue = readyCount.toFloat() / totalChecks.toFloat(),
        animationSpec = tween(350),
        label = "readinessProgress",
    )

    val pulseTransition = rememberInfiniteTransition(label = "statusPulse")
    val pulseScale by pulseTransition.animateFloat(
        initialValue = 1f,
        targetValue = if (isActiveConnection && !isPaused) 1.65f else 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(1150, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "pulseScale",
    )
    val pulseAlpha by pulseTransition.animateFloat(
        initialValue = if (isActiveConnection && !isPaused) 0.55f else 0f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(
            animation = tween(1150, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "pulseAlpha",
    )

    val flavorLabel = if (BuildConfig.IS_GITHUB_FLAVOR) "GitHub" else "Play"
    val healthChipLabel = when {
        isPaused -> "Paused"
        connectionStatus.state == ConnectionState.CONNECTED -> "Live"
        isTransitioning -> "Syncing"
        accessibilityGranted -> "Ready"
        else -> "Setup"
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .systemBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // ─── Top Brand Header ───
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.weight(1f),
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.primaryContainer),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_notification),
                        contentDescription = "OmniPilot logo",
                        tint = colors.onPrimaryContainer,
                        modifier = Modifier.size(24.dp),
                    )
                }
                Column {
                    Text(
                        text = "OmniPilot",
                        style = MaterialTheme.typography.headlineSmall,
                        color = colors.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MiniBadge(
                            text = flavorLabel,
                            containerColor = colors.secondaryContainer,
                            contentColor = colors.onSecondaryContainer,
                        )
                        Text(
                            text = "v${BuildConfig.VERSION_NAME}",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                }
            }

            Surface(
                shape = CircleShape,
                color = statusContainerColor,
                border = BorderStroke(1.dp, statusColor.copy(alpha = 0.25f)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(statusColor),
                    )
                    Text(
                        text = healthChipLabel,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.onSurface,
                        maxLines = 1,
                    )
                }
            }
        }

        // ─── Hero Connection Card ───
        ElevatedCard(
            modifier = Modifier
                .fillMaxWidth()
                .animateContentSize(animationSpec = tween(260)),
            shape = RoundedCornerShape(24.dp),
            colors = CardDefaults.elevatedCardColors(
                containerColor = colors.surfaceContainerLow,
            ),
            elevation = CardDefaults.elevatedCardElevation(defaultElevation = 2.dp),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                // Status Hero Row with pulsing indicator ring
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Box(
                        modifier = Modifier.size(48.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .scale(pulseScale)
                                .alpha(pulseAlpha)
                                .clip(CircleShape)
                                .background(statusColor),
                        )
                        Box(
                            modifier = Modifier
                                .size(42.dp)
                                .clip(CircleShape)
                                .background(statusContainerColor),
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(16.dp)
                                    .clip(CircleShape)
                                    .background(statusColor),
                            )
                        }
                    }

                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = statusTitle,
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = statusSubtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                // Smart URL Input
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedTextField(
                        value = urlInput,
                        onValueChange = onUrlChange,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(16.dp),
                        singleLine = true,
                        label = { Text("Pairing Server URL") },
                        placeholder = {
                            Text(
                                "wss://host/?code=XXXX-XXXX",
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                        leadingIcon = {
                            val iconRes = when (urlState) {
                                UrlSchemeState.SECURE_WSS -> R.drawable.ic_lock
                                UrlSchemeState.INSECURE_WS -> R.drawable.ic_warning
                                UrlSchemeState.INVALID -> R.drawable.ic_error
                                UrlSchemeState.EMPTY -> R.drawable.ic_link
                            }
                            val tint = when (urlState) {
                                UrlSchemeState.SECURE_WSS -> semantic.success
                                UrlSchemeState.INSECURE_WS -> semantic.warning
                                UrlSchemeState.INVALID -> colors.error
                                UrlSchemeState.EMPTY -> colors.onSurfaceVariant
                            }
                            Icon(
                                painter = painterResource(iconRes),
                                contentDescription = "URL scheme status",
                                tint = tint,
                                modifier = Modifier.size(20.dp),
                            )
                        },
                        trailingIcon = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (urlInput.isNotEmpty()) {
                                    IconButton(onClick = onClearUrl) {
                                        Icon(
                                            painter = painterResource(R.drawable.ic_clear),
                                            contentDescription = "Clear URL",
                                            tint = colors.onSurfaceVariant,
                                            modifier = Modifier.size(20.dp),
                                        )
                                    }
                                }
                                IconButton(onClick = onPasteUrl) {
                                    Icon(
                                        painter = painterResource(R.drawable.ic_paste),
                                        contentDescription = "Paste URL from clipboard",
                                        tint = colors.primary,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        },
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Uri,
                            imeAction = ImeAction.Go,
                        ),
                        keyboardActions = KeyboardActions(
                            onGo = {
                                if (!isActiveConnection && urlInput.isNotBlank()) {
                                    onConnect()
                                }
                            },
                        ),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = colors.primary,
                            unfocusedBorderColor = colors.outlineVariant,
                            focusedContainerColor = colors.surfaceContainer,
                            unfocusedContainerColor = colors.surfaceContainer,
                        ),
                    )

                    // Inline Transport Security Hint
                    when (urlState) {
                        UrlSchemeState.SECURE_WSS -> InlineHint(
                            iconRes = R.drawable.ic_lock,
                            text = "Encrypted TLS connection (wss://)",
                            tint = semantic.success,
                        )
                        UrlSchemeState.INSECURE_WS -> InlineHint(
                            iconRes = R.drawable.ic_warning,
                            text = if (allowInsecureWs) {
                                "Plaintext ws:// enabled — use on trusted LAN/VPN only"
                            } else {
                                "Plaintext ws:// blocked — enable below in Security & Options"
                            },
                            tint = semantic.warning,
                        )
                        UrlSchemeState.INVALID -> InlineHint(
                            iconRes = R.drawable.ic_error,
                            text = "Start with wss:// or ws:// (include ?code=...)",
                            tint = colors.error,
                        )
                        UrlSchemeState.EMPTY -> InlineHint(
                            iconRes = R.drawable.ic_info,
                            text = "Run `omnipilot serve` and paste the pairing URL",
                            tint = colors.onSurfaceVariant,
                        )
                    }
                }

                // Dismissible Error Banner
                AnimatedVisibility(
                    visible = !connectionStatus.errorMessage.isNullOrBlank(),
                    enter = fadeIn() + expandVertically(),
                    exit = fadeOut() + shrinkVertically(),
                ) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.errorContainer,
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                painter = painterResource(R.drawable.ic_error),
                                contentDescription = "Connection error",
                                tint = colors.error,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = connectionStatus.errorMessage.orEmpty(),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.onErrorContainer,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(
                                onClick = onDismissError,
                                modifier = Modifier.size(40.dp),
                            ) {
                                Icon(
                                    painter = painterResource(R.drawable.ic_clear),
                                    contentDescription = "Dismiss error",
                                    tint = colors.onErrorContainer,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                }

                // Primary Action Pills
                AnimatedContent(
                    targetState = isActiveConnection,
                    transitionSpec = { fadeIn(tween(200)) togetherWith fadeOut(tween(150)) },
                    label = "connectionActions",
                ) { active ->
                    if (active) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Button(
                                onClick = onDisconnect,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(50.dp),
                                shape = CircleShape,
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = colors.error,
                                    contentColor = colors.onError,
                                ),
                            ) {
                                Icon(
                                    painter = painterResource(R.drawable.ic_power_off),
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "Disconnect",
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            FilledTonalButton(
                                onClick = onTogglePause,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(50.dp),
                                shape = CircleShape,
                                colors = if (isPaused) {
                                    ButtonDefaults.filledTonalButtonColors(
                                        containerColor = semantic.warningContainer,
                                        contentColor = semantic.onWarningContainer,
                                    )
                                } else {
                                    ButtonDefaults.filledTonalButtonColors()
                                },
                            ) {
                                Icon(
                                    painter = painterResource(
                                        if (isPaused) R.drawable.ic_play else R.drawable.ic_pause,
                                    ),
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = if (isPaused) "Resume" else "Pause",
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    } else {
                        Button(
                            onClick = onConnect,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(52.dp),
                            shape = CircleShape,
                        ) {
                            Icon(
                                painter = painterResource(R.drawable.ic_link),
                                contentDescription = null,
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "Connect Device",
                                style = MaterialTheme.typography.labelLarge,
                                maxLines = 1,
                            )
                        }
                    }
                }

                // Live Telemetry Strip
                AnimatedVisibility(visible = isActiveConnection) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        connectionStatus.latencyMs?.let { ms ->
                            TelemetryChip(
                                iconRes = R.drawable.ic_bolt,
                                label = "${ms} ms RTT",
                                tint = semantic.success,
                                containerColor = semantic.successContainer,
                            )
                        }
                        if (!connectionStatus.host.isNullOrBlank()) {
                            TelemetryChip(
                                iconRes = R.drawable.ic_link,
                                label = connectionStatus.host,
                                tint = colors.primary,
                                containerColor = colors.surfaceContainerHigh,
                            )
                        }
                        if (keepAwakeMode != "none") {
                            TelemetryChip(
                                iconRes = R.drawable.ic_keep_awake,
                                label = if (keepAwakeMode == "accessibility_overlay") "Screen Awake" else "CPU Awake",
                                tint = semantic.info,
                                containerColor = semantic.infoContainer,
                            )
                        }
                        if (imeActive) {
                            TelemetryChip(
                                iconRes = R.drawable.ic_keyboard,
                                label = "IME Active",
                                tint = semantic.success,
                                containerColor = semantic.successContainer,
                            )
                        }
                    }
                }
            }
        }

        // ─── Device Readiness / Permissions Card ───
        DashboardCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionHeader(
                    iconRes = R.drawable.ic_shield,
                    title = "Device Readiness",
                )
                MiniBadge(
                    text = "$readyCount/$totalChecks ready",
                    containerColor = if (accessibilityGranted && storageStatus.granted) {
                        semantic.successContainer
                    } else {
                        semantic.warningContainer
                    },
                    contentColor = if (accessibilityGranted && storageStatus.granted) {
                        semantic.onSuccessContainer
                    } else {
                        semantic.onWarningContainer
                    },
                )
            }

            LinearProgressIndicator(
                progress = { readinessProgress },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp)
                    .clip(CircleShape),
                color = if (accessibilityGranted) semantic.success else colors.primary,
                trackColor = colors.surfaceContainerHighest,
                strokeCap = StrokeCap.Round,
            )

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PermissionRow(
                    iconRes = R.drawable.ic_accessibility,
                    title = "Accessibility Service",
                    subtitle = "UI coordinates, gestures & API 30+ capture",
                    granted = accessibilityGranted,
                    badgeLabel = if (accessibilityGranted) "Active" else "Required",
                    isRequired = !accessibilityGranted,
                    onClick = {
                        if (!accessibilityGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            showRestrictedSheet = true
                        } else {
                            onGrantAccessibility()
                        }
                    },
                )
                if (!accessibilityGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    TextButton(
                        onClick = { showRestrictedSheet = true },
                        modifier = Modifier.align(Alignment.Start),
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_info),
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = "Android 13+ Restricted Settings Guide",
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                }

                PermissionRow(
                    iconRes = R.drawable.ic_screen_cast,
                    title = "Screen & Internal Audio",
                    subtitle = "MediaProjection & AudioPlaybackCapture",
                    granted = projectionGranted,
                    badgeLabel = if (projectionGranted) "Ready" else "Optional",
                    onClick = onGrantProjection,
                )

                PermissionRow(
                    iconRes = R.drawable.ic_folder,
                    title = "File Storage ($flavorLabel)",
                    subtitle = storageStatus.summary,
                    granted = storageStatus.granted,
                    badgeLabel = if (storageStatus.granted) "Granted" else "Manage",
                    onClick = onManageStorage,
                )

                PermissionRow(
                    iconRes = R.drawable.ic_notifications,
                    title = "Persistent Notification",
                    subtitle = "1-tap Pause & Disconnect kill-switch",
                    granted = notificationGranted,
                    badgeLabel = if (notificationGranted) "Granted" else "Required",
                    isRequired = !notificationGranted,
                    onClick = onGrantNotification,
                )

                PermissionRow(
                    iconRes = R.drawable.ic_keyboard,
                    title = "OmniPilot Keyboard (IME)",
                    subtitle = when {
                        imeActive -> "Active — full Ctrl+W, F1–F24 & direct typing"
                        imeEnabled -> "Enabled — tap to select OmniPilot Keyboard"
                        else -> "Optional for hardware key combos & typing"
                    },
                    granted = imeActive,
                    badgeLabel = when {
                        imeActive -> "Active"
                        imeEnabled -> "Select"
                        else -> "Optional"
                    },
                    onClick = onManageIme,
                )
                if (imeEnabled && !imeActive) {
                    TextButton(
                        onClick = onOpenImeSettings,
                        modifier = Modifier.align(Alignment.Start),
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_open_external),
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = "Open Keyboard Settings",
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                }
            }
        }

        // ─── Collapsible Security & Options Card ───
        val chevronRotation by animateFloatAsState(
            targetValue = if (securityExpanded) 180f else 0f,
            animationSpec = tween(220),
            label = "chevronRotation",
        )
        DashboardCard {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button) { securityExpanded = !securityExpanded }
                    .padding(vertical = 2.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionHeader(
                    iconRes = R.drawable.ic_tune,
                    title = "Security & Options",
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    MiniBadge(
                        text = if (allowInsecureWs) "ws:// on" else "TLS only",
                        containerColor = if (allowInsecureWs) semantic.warningContainer else colors.surfaceContainerHigh,
                        contentColor = if (allowInsecureWs) semantic.onWarningContainer else colors.onSurfaceVariant,
                    )
                    Icon(
                        painter = painterResource(R.drawable.ic_chevron_down),
                        contentDescription = if (securityExpanded) "Collapse security options" else "Expand security options",
                        tint = colors.onSurfaceVariant,
                        modifier = Modifier
                            .size(22.dp)
                            .rotate(chevronRotation),
                    )
                }
            }

            AnimatedVisibility(
                visible = securityExpanded,
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically(),
            ) {
                Column(
                    modifier = Modifier.padding(top = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    HorizontalDivider(color = colors.outlineVariant.copy(alpha = 0.6f))
                    SettingSwitchRow(
                        iconRes = if (allowInsecureWs) R.drawable.ic_warning else R.drawable.ic_lock,
                        iconTint = if (allowInsecureWs) semantic.warning else semantic.success,
                        title = "Allow insecure ws://",
                        subtitle = "Permit unencrypted connections for local LAN / VPS testing",
                        checked = allowInsecureWs,
                        onCheckedChange = onAllowInsecureWsChange,
                    )
                    SettingSwitchRow(
                        iconRes = R.drawable.ic_shield,
                        iconTint = colors.primary,
                        title = "Confirm sensitive actions",
                        subtitle = "Prompt Allow/Deny before remote file writes",
                        checked = confirmSensitive,
                        onCheckedChange = onConfirmSensitiveChange,
                    )
                    SettingSwitchRow(
                        iconRes = R.drawable.ic_accessibility,
                        iconTint = colors.tertiary,
                        title = "Include layout nodes",
                        subtitle = "Expose non-interactive text & containers in UI tree",
                        checked = includeAllNodes,
                        onCheckedChange = onIncludeAllNodesChange,
                    )

                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp),
                        shape = RoundedCornerShape(14.dp),
                        color = semantic.infoContainer,
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                painter = painterResource(R.drawable.ic_info),
                                contentDescription = null,
                                tint = semantic.info,
                                modifier = Modifier
                                    .padding(top = 1.dp)
                                    .size(18.dp),
                            )
                            Text(
                                text = "All sessions authenticate via single-use pairing code + HMAC-SHA256 challenge-response. Use Pause or Disconnect anytime to halt control instantly.",
                                style = MaterialTheme.typography.bodySmall,
                                color = semantic.onInfoContainer,
                            )
                        }
                    }
                }
            }
        }

        // ─── Live Activity Log Card ───
        DashboardCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SectionHeader(
                        iconRes = R.drawable.ic_terminal,
                        title = "Activity Log",
                    )
                    if (recentLogs.isNotEmpty()) {
                        MiniBadge(
                            text = recentLogs.size.toString(),
                            containerColor = colors.surfaceContainerHigh,
                            contentColor = colors.onSurfaceVariant,
                        )
                    }
                }
                if (recentLogs.isNotEmpty()) {
                    TextButton(onClick = onClearLogs) {
                        Icon(
                            painter = painterResource(R.drawable.ic_delete_sweep),
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text("Clear", style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            if (recentLogs.isEmpty()) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 18.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .background(colors.surfaceContainerHigh),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_terminal),
                            contentDescription = null,
                            tint = colors.onSurfaceVariant,
                            modifier = Modifier.size(22.dp),
                        )
                    }
                    Text(
                        text = "No commands yet",
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.onSurface,
                    )
                    Text(
                        text = "Remote actions and security events appear here live.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant,
                    )
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    recentLogs.take(10).forEach { log ->
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            color = colors.surfaceContainer,
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(
                                    painter = painterResource(
                                        if (log.ok) R.drawable.ic_check_circle else R.drawable.ic_error,
                                    ),
                                    contentDescription = if (log.ok) "Succeeded" else "Failed",
                                    tint = if (log.ok) semantic.success else colors.error,
                                    modifier = Modifier.size(16.dp),
                                )
                                Text(
                                    text = log.timestamp,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = colors.onSurfaceVariant,
                                    maxLines = 1,
                                )
                                Text(
                                    text = log.summary,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = colors.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                MiniBadge(
                                    text = if (log.ok) "OK" else "ERR",
                                    containerColor = if (log.ok) semantic.successContainer else colors.errorContainer,
                                    contentColor = if (log.ok) semantic.onSuccessContainer else colors.onErrorContainer,
                                )
                            }
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(6.dp))
    }
}

@Composable
private fun DashboardCard(
    content: @Composable () -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .animateContentSize(animationSpec = tween(220)),
        shape = RoundedCornerShape(22.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            content()
        }
    }
}

@Composable
private fun SectionHeader(
    @DrawableRes iconRes: Int,
    title: String,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            painter = painterResource(iconRes),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(19.dp),
        )
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun MiniBadge(
    text: String,
    containerColor: Color,
    contentColor: Color,
) {
    Box(
        modifier = Modifier
            .clip(CircleShape)
            .background(containerColor)
            .padding(horizontal = 8.dp, vertical = 3.dp),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun InlineHint(
    @DrawableRes iconRes: Int,
    text: String,
    tint: Color,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            painter = painterResource(iconRes),
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(14.dp),
        )
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = tint,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun TelemetryChip(
    @DrawableRes iconRes: Int,
    label: String,
    tint: Color,
    containerColor: Color,
) {
    Surface(
        shape = CircleShape,
        color = containerColor,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(
                painter = painterResource(iconRes),
                contentDescription = null,
                tint = tint,
                modifier = Modifier.size(14.dp),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun PermissionRow(
    @DrawableRes iconRes: Int,
    title: String,
    subtitle: String,
    granted: Boolean,
    badgeLabel: String,
    isRequired: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val semantic = LocalPilotSemanticColors.current

    val iconBg = when {
        granted -> semantic.successContainer
        isRequired -> semantic.warningContainer
        else -> colors.surfaceContainerHigh
    }
    val iconTint = when {
        granted -> semantic.success
        isRequired -> semantic.warning
        else -> colors.onSurfaceVariant
    }
    val badgeBg = when {
        granted -> semantic.successContainer
        isRequired -> semantic.warningContainer
        else -> colors.surfaceContainerHighest
    }
    val badgeFg = when {
        granted -> semantic.onSuccessContainer
        isRequired -> semantic.onWarningContainer
        else -> colors.onSurfaceVariant
    }

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(role = Role.Button, onClick = onClick),
        shape = RoundedCornerShape(16.dp),
        color = colors.surfaceContainer,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(iconBg),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(iconRes),
                    contentDescription = null,
                    tint = iconTint,
                    modifier = Modifier.size(20.dp),
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            MiniBadge(
                text = badgeLabel,
                containerColor = badgeBg,
                contentColor = badgeFg,
            )
            Icon(
                painter = painterResource(R.drawable.ic_chevron_right),
                contentDescription = "Configure $title",
                tint = colors.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@Composable
private fun SettingSwitchRow(
    @DrawableRes iconRes: Int,
    iconTint: Color,
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(role = Role.Switch) { onCheckedChange(!checked) }
            .padding(horizontal = 4.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(
            painter = painterResource(iconRes),
            contentDescription = null,
            tint = iconTint,
            modifier = Modifier.size(20.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = colors.onSurface,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
        )
    }
}
