package dev.pill.app

import java.io.InputStream

/** The open-source notices inside Google's own libraries, gathered as the app is built (`GoogleNotices` in build.gradle.kts). */
internal object BuildNotices : NoticesBridge {
    const val FILE = "THIRD_PARTY_NOTICES-google-play-services.txt"

    override fun read(open: (asset: String) -> InputStream): List<BuildNotice> =
        listOf(BuildNotice(FILE, "Google Play services and Firebase", open("play-licenses/$FILE").use { it.readBytes().decodeToString() }))
}
