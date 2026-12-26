package app.drift.workspace.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp

/** The part of Markdown AIs use in reports: headings, lists, code, tables as text, bold, links. */
sealed interface Md {
    data class Heading(val level: Int, val text: String) : Md
    data class Item(val mark: String, val depth: Int, val text: String) : Md
    data class CodeBlock(val text: String) : Md
    data class Para(val text: String) : Md
}

fun parseMarkdown(src: String): List<Md> {
    val out = ArrayList<Md>()
    val para = ArrayList<String>()
    fun flush() { if (para.isNotEmpty()) { out += Md.Para(para.joinToString("\n")); para.clear() } }
    val lines = src.replace("\r\n", "\n").replace(Regex("<!--[\\s\\S]*?-->"), "").split("\n")
    var i = 0
    while (i < lines.size) {
        val l = lines[i]
        val fence = Regex("""^\s*(```+|~~~+)""").find(l)?.groupValues?.get(1)
        val head = Regex("""^(#{1,6})\s+(.*)$""").find(l)
        val item = Regex("""^(\s*)([-*+]|\d+[.)])\s+(.*)$""").find(l)
        when {
            fence != null -> {
                flush()
                val code = ArrayList<String>()
                i++
                while (i < lines.size && !lines[i].trim().startsWith(fence)) code += lines[i++]
                out += Md.CodeBlock(code.joinToString("\n"))
            }
            // Columns only line up in a fixed-width font.
            l.trimStart().startsWith("|") -> {
                flush()
                val table = ArrayList<String>()
                while (i < lines.size && lines[i].trimStart().startsWith("|")) { if (!Regex("""^[\s|:\-]+$""").matches(lines[i])) table += lines[i].trim(); i++ }
                out += Md.CodeBlock(table.joinToString("\n"))
                continue
            }
            head != null -> { flush(); out += Md.Heading(head.groupValues[1].length, head.groupValues[2]) }
            item != null -> { flush(); out += Md.Item(if (item.groupValues[2][0].isDigit()) item.groupValues[2] else "•", item.groupValues[1].length / 2, item.groupValues[3]) }
            l.isBlank() || Regex("""^\s*([-*_])(\s*\1){2,}\s*$""").matches(l) -> flush()
            else -> para += l.trimEnd()
        }
        i++
    }
    flush()
    return out
}

private val INLINE = Regex("""`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)]\((https?://[^\s)]+)\)""")

fun inline(text: String, accent: Color): AnnotatedString = buildAnnotatedString {
    var at = 0
    for (m in INLINE.findAll(text)) {
        append(text.substring(at, m.range.first))
        val (code, bold, label, href) = m.destructured
        when {
            code.isNotEmpty() -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(code) }
            bold.isNotEmpty() -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(inline(bold, accent)) }
            else -> withLink(LinkAnnotation.Url(href, TextLinkStyles(SpanStyle(color = accent, textDecoration = TextDecoration.Underline)))) { append(label) }
        }
        at = m.range.last + 1
    }
    append(text.substring(at))
}

@Composable
fun Markdown(text: String) {
    val parts = remember(text) { parseMarkdown(text) }
    val accent = MaterialTheme.colorScheme.primary
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for (p in parts) when (p) {
                is Md.Heading -> Text(inline(p.text, accent), style = if (p.level <= 2) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 4.dp))
                is Md.Item -> Row(Modifier.padding(start = (p.depth.coerceAtMost(4) * 14).dp), Arrangement.spacedBy(8.dp)) { Text(p.mark, style = MaterialTheme.typography.bodyMedium); Text(inline(p.text, accent), style = MaterialTheme.typography.bodyMedium) }
                is Md.CodeBlock -> CodeText(p.text)
                is Md.Para -> Text(inline(p.text, accent), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}
