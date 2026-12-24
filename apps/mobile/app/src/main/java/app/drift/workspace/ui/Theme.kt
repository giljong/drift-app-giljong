package app.drift.workspace.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/** The desktop app's colours (src/renderer/styles.css), and a light set beside them. */
private val dark = darkColorScheme(
    primary = Color(0xFF7DB4E6), onPrimary = Color(0xFF08243C), primaryContainer = Color(0xFF1D3C58), onPrimaryContainer = Color(0xFFD5E8F9),
    secondary = Color(0xFFB4C4D6), onSecondary = Color(0xFF1C2A38), secondaryContainer = Color(0xFF1B2430), onSecondaryContainer = Color(0xFFD9E2EC),
    background = Color(0xFF0B0D11), onBackground = Color(0xFFF2F4F6), surface = Color(0xFF0B0D11), onSurface = Color(0xFFF2F4F6), onSurfaceVariant = Color(0xFFA0AAB6),
    surfaceContainerLowest = Color(0xFF0B0D11), surfaceContainerLow = Color(0xFF12161D), surfaceContainer = Color(0xFF151A22), surfaceContainerHigh = Color(0xFF1B212B), surfaceContainerHighest = Color(0xFF222934),
    outline = Color(0xFF5C6673), outlineVariant = Color(0xFF262D38), error = Color(0xFFE58B96), onError = Color(0xFF3A0B12),
)
private val light = lightColorScheme(
    primary = Color(0xFF2B6CA8), onPrimary = Color.White, primaryContainer = Color(0xFFD9E9F7), onPrimaryContainer = Color(0xFF0D2F4D),
    secondary = Color(0xFF26313D), onSecondary = Color.White, secondaryContainer = Color(0xFFE6ECF2), onSecondaryContainer = Color(0xFF26313D),
    background = Color(0xFFF6F7F9), onBackground = Color(0xFF191F28), surface = Color(0xFFF6F7F9), onSurface = Color(0xFF191F28), onSurfaceVariant = Color(0xFF5B6673),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White, surfaceContainer = Color(0xFFFFFFFF), surfaceContainerHigh = Color(0xFFEDF0F4), surfaceContainerHighest = Color(0xFFE4E8ED),
    outline = Color(0xFF9AA4B0), outlineVariant = Color(0xFFDDE2E8), error = Color(0xFFB83A4B), onError = Color.White,
)

@Composable
fun DriftTheme(content: @Composable () -> Unit) = MaterialTheme(
    colorScheme = if (isSystemInDarkTheme()) dark else light,
    shapes = Shapes(small = RoundedCornerShape(8.dp), medium = RoundedCornerShape(12.dp), large = RoundedCornerShape(16.dp)),
    content = content,
)

/** The computer names a tone, this is what it looks like here. */
@Composable
fun toneColor(tone: String): Color {
    val d = isSystemInDarkTheme()
    return when (tone) {
        "work" -> if (d) Color(0xFF7DB4E6) else Color(0xFF2B6CA8)
        "need" -> if (d) Color(0xFFDDB06B) else Color(0xFF8F5F0D)
        "bad" -> if (d) Color(0xFFE58B96) else Color(0xFFB83A4B)
        "ok" -> if (d) Color(0xFF55CB8D) else Color(0xFF1B7F4B)
        "review" -> if (d) Color(0xFFB59BE8) else Color(0xFF6B4BB0)
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
}
