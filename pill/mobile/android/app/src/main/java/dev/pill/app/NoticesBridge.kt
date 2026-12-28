package dev.pill.app

import java.io.InputStream

/** A licence text this build carries beside the web client's own: what the page lists it as, and all its words. */
internal class BuildNotice(val file: String, val name: String, val text: String)

/**
 * The licence texts a build carries beside the web client's own (`licenses/`), as [PillNativePlugin] reads them out to the
 * page. Each flavor has its own `BuildNotices`: `src/foss` has none. They are the app's own assets, not the web client's,
 * so they are there whichever web client runs, an in-app update's too.
 */
internal interface NoticesBridge {
    /** `open` opens one of the app's assets. Throws when one that should be there is not. */
    fun read(open: (asset: String) -> InputStream): List<BuildNotice>
}
