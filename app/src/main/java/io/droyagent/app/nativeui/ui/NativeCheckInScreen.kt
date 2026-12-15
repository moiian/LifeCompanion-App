package io.droyagent.app.nativeui.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag

/** Reserved root destination for future check-in features. */
@Composable
fun NativeCheckInScreen() {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface).testTag("native-check-in"))
}
