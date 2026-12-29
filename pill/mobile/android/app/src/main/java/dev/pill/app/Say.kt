package dev.pill.app

/**
 * Words with something put in them, in the app's languages. The tables (`strings.xml`) hold no space beside a
 * placeholder in Chinese: whether one belongs there depends on what is put in (`到发布检查`, but `到 Pill`), so it is added
 * here, as the web client's `t()` does (wiki `architecture/i18n-chinese-localization/glossary` §6). English is left as it
 * is written. iOS's is PillCore's `Say.swift`, rule for rule. Pure: no `android.*`.
 */
object Say {
    private val PLACEHOLDER = Regex("""%(?:(\d+)\$)?s""")

    /** [text] with each `%1$s` (or `%s`, in order) replaced, one space between a Chinese character and a Latin one or a digit. */
    fun fill(text: String, vararg values: String): String {
        val out = StringBuilder()
        var next = 0
        var at = 0
        for (m in PLACEHOLDER.findAll(text)) {
            append(out, text.substring(at, m.range.first), afterValue = at > 0)
            val i = m.groupValues[1].toIntOrNull()?.minus(1) ?: next++
            append(out, values.getOrElse(i) { "" }, afterValue = true)
            at = m.range.last + 1
        }
        append(out, text.substring(at), afterValue = at > 0)
        return out.toString()
    }

    private fun append(out: StringBuilder, part: String, afterValue: Boolean) {
        val before = out.lastOrNull { !isBidi(it) }
        val first = part.firstOrNull { !isBidi(it) }
        if (afterValue && before != null && first != null && (isHan(before) && isLatin(first) || isLatin(before) && isHan(first))) out.append(' ')
        out.append(part)
    }

    /** A Chinese character: never its punctuation, which carries its own space. */
    fun isHan(c: Char): Boolean = c in '\u3400'..'\u9fff' || c in '\uf900'..'\ufaff'

    /** Drawn a whole em wide: Chinese, Japanese and Korean characters and their full-width punctuation. */
    fun isWide(c: Char): Boolean = c in '\u2e80'..'\ua4cf' || c in '\uac00'..'\ud7a3' || c in '\uf900'..'\ufaff' || c in '\uff00'..'\uff60'

    /** A letter or a digit beside which Chinese takes a space; `+` ends a count (`999+`). */
    private fun isLatin(c: Char): Boolean = c == '+' || Character.isLetterOrDigit(c) && !isWide(c)

    /** The marks that hold a name's direction: looked through. */
    private fun isBidi(c: Char): Boolean = c in '\u2066'..'\u2069' || c == '\u200e' || c == '\u200f'
}
