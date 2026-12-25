package dev.pill.app

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Binder
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsServiceConnection
import androidx.browser.customtabs.CustomTabsSession

/** How long after coming back a sign-in's return may still be read before its tab counts as closed. */
internal const val SIGN_IN_CLOSED_MS = 1_000L

/**
 * A sign-in's Custom Tab as the activity under it sees it, apart from the views and the browser (so each step is
 * unit-tested): back in front with the tab gone, the person closed it, unless they only minimized it, or its return is
 * only now being read (the system can freeze an app behind others, and what reached its port waits until it is back).
 * One for each tab. Main thread only.
 */
internal class SignInTabLatch(
    /** In a tab over this activity. False in a browser of its own, where coming back says nothing. */
    private val inTab: Boolean,
    /** The activity is in front as the tab is opened; it makes way (`paused`) when the tab shows. */
    private var inFront: Boolean,
    private val post: (Runnable, Long) -> Unit,
    private val unpost: (Runnable) -> Unit,
    private val closed: () -> Unit,
) {
    /** The activity made way for the tab, or already had when it was opened. */
    private var left = !inFront
    private var minimized = false
    /** The browser says the tab is on screen. Never said without a session, so taken as not. */
    private var isShown = false
    private var isOver = false

    private val check = Runnable {
        if (!isOver && inFront && !minimized) {
            isOver = true
            closed()
        }
    }

    fun paused() {
        inFront = false
        left = true
        unpost(check)
    }

    fun resumed() {
        inFront = true
        look()
    }

    /** The tab shrank to a small window over the app: still there, and its sign-in with it. */
    fun minimized() {
        minimized = true
        unpost(check)
    }

    /** Back to its full size, over the activity, which is paused by it (or it closes, and the activity stays in front). */
    fun unminimized() {
        minimized = false
        isShown = true
        look()
    }

    fun shown() {
        isShown = true
    }

    /** Another app or the Home Screen is in front of it, or it is gone. */
    fun hidden() {
        isShown = false
    }

    /**
     * Whether Pill comes forward as the sign-in ends: over its own tab, never over an app the person has since gone to. For
     * a return just caught, that is where they are; anything else can end it long after they left.
     */
    fun comesForward(caught: Boolean): Boolean = inTab && !inFront && (caught || (isShown && !minimized))

    /** The sign-in ended: nothing here counts any more. */
    fun over() {
        isOver = true
        unpost(check)
    }

    private fun look() {
        unpost(check)
        if (inTab && left && inFront && !minimized && !isOver) post(check, SIGN_IN_CLOSED_MS)
    }
}

/**
 * Bound by the browser while a sign-in's tab is open, which keeps Pill, listening behind it, as alive as the browser
 * itself ([KEEP_ALIVE]). It does nothing and answers nothing: exported because the browser is another app, and all any app
 * gets by binding it is Pill running. Started instead, which only another app would do, it stops at once.
 */
class SignInKeepAliveService : Service() {
    private val nothing = Binder()

    override fun onBind(intent: Intent?): IBinder = nothing

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        stopSelf(startId)
        return START_NOT_STICKY
    }

    companion object {
        /** The extra Chrome and the browsers made from it read; others leave it. Only a tab with a session has it heard. */
        private const val KEEP_ALIVE = "android.support.customtabs.extra.KEEP_ALIVE"

        fun keepAlive(context: Context, tab: Intent) {
            tab.putExtra(KEEP_ALIVE, Intent().setComponent(ComponentName(context, SignInKeepAliveService::class.java)))
        }
    }
}

/**
 * The browser's Custom Tabs service, bound while one sign-in's tab is out, for the session it is opened with. The browser
 * may keep the session's callback, and this with it, for as long as Pill runs: it holds the app alone, never the activity,
 * and once closed nothing of the sign-in. Main thread only.
 */
internal class SignInBrowser(context: Context) : CustomTabsServiceConnection() {
    private val context: Context = context.applicationContext
    /** Told as the tab is shown, hidden, minimized and brought back; let go of by [close]. */
    var latch: SignInTabLatch? = null
    private val callback = object : CustomTabsCallback() {
        override fun onNavigationEvent(navigationEvent: Int, extras: Bundle?) {
            when (navigationEvent) {
                TAB_SHOWN -> latch?.shown()
                TAB_HIDDEN -> latch?.hidden()
            }
        }

        override fun onMinimized(extras: Bundle) {
            latch?.minimized()
        }

        override fun onUnminimized(extras: Bundle) {
            latch?.unminimized()
        }
    }
    private val main = Handler(Looper.getMainLooper())
    private var waiting: ((CustomTabsSession?) -> Unit)? = null
    private var isOpen = true

    /** `then` with a session, or with null when the browser gives none within [WAIT_MS]: the tab opens all the same. */
    fun session(browser: String, then: (CustomTabsSession?) -> Unit) {
        waiting = then
        val binds = runCatching { CustomTabsClient.bindCustomTabsService(context, browser, this) }.getOrDefault(false)
        if (binds) main.postDelayed({ answer(null) }, WAIT_MS) else answer(null)
    }

    override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
        if (waiting != null) answer(runCatching { client.newSession(callback) }.getOrNull())
    }

    override fun onServiceDisconnected(name: ComponentName) = Unit

    /** Lets the browser's service go. Its own hold on Pill ends with the tab. */
    fun close() {
        waiting = null
        latch = null
        if (!isOpen) return
        isOpen = false
        runCatching { context.unbindService(this) }
    }

    private fun answer(session: CustomTabsSession?) {
        val then = waiting ?: return
        waiting = null
        then(session)
    }

    private companion object {
        /** A browser that has to start first takes a moment; without it the tab would have to as well. */
        const val WAIT_MS = 2_000L
    }
}
