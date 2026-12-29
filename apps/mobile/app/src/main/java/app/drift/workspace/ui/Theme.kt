package app.drift.workspace.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The desktop app's colours (src/renderer/styles.css), and a light set beside them. */
private val dark = darkColorScheme(
    primary = Color(0xFF8FAEFF), onPrimary = Color(0xFF0B1836), primaryContainer = Color(0xFF26366A), onPrimaryContainer = Color(0xFFDCE5FF),
    secondary = Color(0xFFB6C2DA), onSecondary = Color(0xFF1B2434), secondaryContainer = Color(0xFF263050), onSecondaryContainer = Color(0xFFDDE5FA),
    background = Color(0xFF101215), onBackground = Color(0xFFE8EDF4), surface = Color(0xFF101215), onSurface = Color(0xFFE8EDF4), onSurfaceVariant = Color(0xFF9CA6B5),
    surfaceContainerLowest = Color(0xFF101215), surfaceContainerLow = Color(0xFF171A20), surfaceContainer = Color(0xFF1A1E25), surfaceContainerHigh = Color(0xFF1D222A), surfaceContainerHighest = Color(0xFF272D38),
    outline = Color(0xFF626C7B), outlineVariant = Color(0xFF2B313C), error = Color(0xFFE58B96), onError = Color(0xFF3A0B12),
)
private val light = lightColorScheme(
    primary = Color(0xFF3558C4), onPrimary = Color.White, primaryContainer = Color(0xFFDDE5FF), onPrimaryContainer = Color(0xFF14286B),
    secondary = Color(0xFF26313D), onSecondary = Color.White, secondaryContainer = Color(0xFFE1E8FB), onSecondaryContainer = Color(0xFF24304F),
    background = Color(0xFFF6F7F9), onBackground = Color(0xFF191F28), surface = Color(0xFFF6F7F9), onSurface = Color(0xFF191F28), onSurfaceVariant = Color(0xFF5B6673),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White, surfaceContainer = Color(0xFFFFFFFF), surfaceContainerHigh = Color(0xFFEDF0F4), surfaceContainerHighest = Color(0xFFE4E8ED),
    outline = Color(0xFF9AA4B0), outlineVariant = Color(0xFFDDE2E8), error = Color(0xFFB83A4B), onError = Color.White,
)

/** Under white text, on both sets: what the desktop calls --accent-fill. */
val AccentFill = Color(0xFF456CD9)

/** Hangul stands close by itself: the spacing made for Latin letters pulls it apart. */
private fun TextStyle.as_(size: Int, line: Int, weight: FontWeight = FontWeight.Normal) = copy(fontSize = size.sp, lineHeight = line.sp, letterSpacing = 0.sp, fontWeight = weight)
private val type = Typography().run {
    copy(
        headlineSmall = headlineSmall.as_(24, 32, FontWeight.Bold), titleLarge = titleLarge.as_(22, 28, FontWeight.Bold), titleMedium = titleMedium.as_(18, 25, FontWeight.Bold), titleSmall = titleSmall.as_(16, 22, FontWeight.Bold),
        bodyLarge = bodyLarge.as_(16, 23), bodyMedium = bodyMedium.as_(15, 22), bodySmall = bodySmall.as_(13, 19),
        labelLarge = labelLarge.as_(15, 20, FontWeight.SemiBold), labelMedium = labelMedium.as_(12, 16, FontWeight.Medium), labelSmall = labelSmall.as_(11, 15, FontWeight.Medium),
    )
}

@Composable
fun DriftTheme(content: @Composable () -> Unit) = MaterialTheme(
    colorScheme = if (isSystemInDarkTheme()) dark else light,
    shapes = Shapes(small = RoundedCornerShape(8.dp), medium = RoundedCornerShape(12.dp), large = RoundedCornerShape(16.dp)),
    typography = type,
    content = content,
)

/** The computer names a tone, this is what it looks like here. */
@Composable
fun toneColor(tone: String): Color {
    val d = isSystemInDarkTheme()
    return when (tone) {
        "work" -> if (d) Color(0xFF8FAEFF) else Color(0xFF3558C4)
        "need" -> if (d) Color(0xFFDDB06B) else Color(0xFF8F5F0D)
        "bad" -> if (d) Color(0xFFE58B96) else Color(0xFFB83A4B)
        "ok" -> if (d) Color(0xFF55CB8D) else Color(0xFF1B7F4B)
        "review" -> if (d) Color(0xFFB79BF0) else Color(0xFF6B4BB0)
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
}
