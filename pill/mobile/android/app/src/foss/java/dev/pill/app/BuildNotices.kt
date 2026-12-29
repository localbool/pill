package dev.pill.app

import java.io.InputStream

/** Everything in this build has its notice in the web client's own `licenses/`. */
internal object BuildNotices : NoticesBridge {
    override fun read(open: (asset: String) -> InputStream): List<BuildNotice> = emptyList()
}
