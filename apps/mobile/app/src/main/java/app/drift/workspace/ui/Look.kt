package app.drift.workspace.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SecondaryTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.drift.workspace.link.Choice

/** What the screens share in looks. The desktop's side of it is docs/workspace/DESIGN.md. */

/** The one main action of a page, in the colour the desktop uses for it. */
@Composable
fun MainButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) =
    Button(onClick, modifier.heightIn(min = 48.dp), enabled, MaterialTheme.shapes.medium, ButtonDefaults.buttonColors(containerColor = AccentFill, contentColor = Color.White, disabledContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh, disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant), content = content)

/** The keyboard leaves a strip of a phone that lies on its side: only what is written, and its button, has room then. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun cramped(): Boolean = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 480 && WindowInsets.isImeVisible

/** The pages of one thing. All of it stays reachable with one tap, and none of it looks like a button. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TextTabs(items: List<Pair<String, String>>, now: String, modifier: Modifier = Modifier, pick: (String) -> Unit) {
    val at = items.indexOfFirst { it.first == now }.coerceAtLeast(0)
    SecondaryTabRow(at, modifier, containerColor = Color.Transparent, divider = {}) {
        items.forEachIndexed { i, (id, label) ->
            Tab(i == at, { pick(id) }, selectedContentColor = MaterialTheme.colorScheme.primary, unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                text = { Text(label, style = MaterialTheme.typography.labelLarge, fontWeight = if (i == at) FontWeight.Bold else FontWeight.Medium, maxLines = 1, softWrap = false) })
        }
    }
}

/** Lines that belong together. */
@Composable
fun Group(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainer, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) { Column(content = content) }

/** What it is about on the left, what holds now on the right, and all of it to tap. */
@Composable
fun ValueRow(title: String, now: String, @DrawableRes icon: Int? = null, role: Role = Role.DropdownList, opened: Boolean = false, open: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(role = role, onClick = open).heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        icon?.let { Icon(painterResource(it), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
        Text(title, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(now, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Icon(if (opened) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }

/** One choice as a line; what there is to choose comes up from below, in reach of the thumb. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PickRow(title: String, now: String, items: List<Choice>, chosen: String? = null, @DrawableRes icon: Int? = null, paths: Boolean = false, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    ValueRow(title, now, icon) { open = true }
    if (open) ModalBottomSheet({ open = false }) {
        Text(title, Modifier.padding(20.dp, 0.dp, 20.dp, 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 16.dp)) {
            for (x in items) {
                val on = if (chosen != null) x.id == chosen else x.label == now
                Row(Modifier.fillMaxWidth().selectable(on, role = Role.RadioButton) { open = false; pick(x.id) }.heightIn(min = 52.dp).padding(20.dp, 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(x.label, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.SemiBold else null)
                        if (x.hint.isNotEmpty()) Text(x.hint, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = if (paths) 1 else 4, overflow = if (paths) TextOverflow.StartEllipsis else TextOverflow.Ellipsis)
                    }
                    if (on) Icon(Icons.Default.Check, null, tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

/** Between the lines of a group. */
@Composable
fun Line() = HorizontalDivider(Modifier.padding(horizontal = 14.dp), color = MaterialTheme.colorScheme.outlineVariant)

/** A line that leads somewhere or does something. */
@Composable
fun ActionRow(text: String, enabled: Boolean = true, danger: Boolean = false, act: () -> Unit) = Row(
    Modifier.fillMaxWidth().clickable(enabled, role = Role.Button, onClick = act).heightIn(min = 48.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
) { Text(text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = if (!enabled) MaterialTheme.colorScheme.outline else if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary) }

/** The other two weights of a button, with the corners everything else has. */
@Composable
fun SoftButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) =
    FilledTonalButton(onClick, modifier.heightIn(min = 44.dp), enabled, MaterialTheme.shapes.medium, contentPadding = PaddingValues(horizontal = 16.dp), content = content)

@Composable
fun LineButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) =
    OutlinedButton(onClick, modifier.heightIn(min = 44.dp), enabled, MaterialTheme.shapes.medium, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), contentPadding = PaddingValues(horizontal = 16.dp), content = content)
