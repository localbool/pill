package dev.pill.app.widgets

// Stand-in snapshots for the DEBUG preview gallery and the layout tests: busy (a normal day), quiet (nothing waiting or
// running) and full (more than any size shows, long names). Times are relative to `now`. Pure.

object WidgetFixtures {
    private const val MIN = 60_000L

    fun of(state: WidgetState, now: Long): WidgetSnapshot = when (state) {
        WidgetState.BUSY -> busy(now)
        WidgetState.QUIET -> quiet(now)
        WidgetState.FULL -> full(now)
    }

    private val projects = listOf(
        WidgetProject("prj_pill", "pill", "code"),
        WidgetProject("prj_site", "pill.dev site", null),
        WidgetProject("prj_router", "pill-router", "server"),
        WidgetProject("prj_legal", "Pill Legal", "briefcase"),
    )

    fun busy(now: Long) = WidgetSnapshot(
        paired = true,
        updatedAt = now,
        waitingCount = 4,
        blockingCount = 1,
        noticesCount = 3,
        asks = listOf(
            WidgetAsk("ask_01", "Approve the Redpill release notes for this week", "prj_pill", "pill", "code", "Writer", now - 12 * MIN, true),
            WidgetAsk("ask_02", "Pick a tagline for the landing page", "prj_site", "pill.dev site", null, "Hive", now - 3 * 60 * MIN, false),
            WidgetAsk("ask_03", "Renew the router pool keys", "prj_router", "pill-router", "server", "Workhorse", now - 26 * 60 * MIN, false),
            WidgetAsk("ask_04", "Sign the processor agreement", "prj_legal", "Pill Legal", "briefcase", "Hive", now - 2 * 24 * 60 * MIN, false),
        ),
        runningCount = 7,
        queuedCount = 2,
        byProject = listOf(
            WidgetLane("prj_pill", "pill", "code", 4),
            WidgetLane("prj_router", "pill-router", "server", 2),
            WidgetLane("", "Home", null, 1),
        ),
        threads = listOf(
            WidgetThread("thr_01", "Wave N7b native widgets", "prj_pill", "pill", "code", "Workhorse", now - 12 * MIN, false),
            WidgetThread("thr_02", "Hive check-in", "prj_pill", "pill", "code", "Hive", now - 20_000, true),
            WidgetThread("thr_03", "Pool quota forecast", "prj_router", "pill-router", "server", "Workhorse", now - 47 * MIN, false),
            WidgetThread("thr_04", "Review 1: deliverable layer", "prj_pill", "pill", "code", "Reviewer", now - 3 * 60 * MIN, false),
            WidgetThread("thr_05", "Morning brief", null, null, null, null, now - 5 * MIN, false),
        ),
        defaultProjectId = "prj_pill",
        projects = projects,
    )

    /** Busy with the App lock on, as the web app writes it: every title and name blank, the rest kept. */
    fun locked(now: Long): WidgetSnapshot {
        val b = busy(now)
        return b.copy(
            redacted = true,
            asks = b.asks.map { it.copy(title = "", projectName = null, projectIcon = null, roleName = null) },
            byProject = b.byProject.map { it.copy(projectName = "", projectIcon = null) },
            threads = b.threads.map { it.copy(title = "", projectName = null, projectIcon = null, roleName = null) },
            projects = b.projects.map { it.copy(name = "", icon = null) },
        )
    }

    fun quiet(now: Long) = WidgetSnapshot(paired = true, updatedAt = now, defaultProjectId = "prj_pill", projects = projects)

    /** Its first thread has run 9 days, as the iOS gallery's has: the clock past a week (`1w`). */
    fun full(now: Long): WidgetSnapshot {
        val long = "Decide whether the unified desktop and mobile redesign ships behind a flag for the first Redpill week"
        val asks = (1..12).map { i ->
            WidgetAsk("ask_f$i", if (i == 1) long else "Ask number $i waiting on you with a longer title than fits", "prj_unified", "Unified Desktop and Mobile Web UX Redesign", "star", "Design Master", now - i * 37 * MIN, i <= 5)
        }
        val threads = (1..12).map { i ->
            WidgetThread("thr_f$i", "Thread $i: implement the widget timeline and its lock screen privacy rules", "prj_unified", "Unified Desktop and Mobile Web UX Redesign", "star", "Workhorse", now - (if (i == 1) 9 * 24 * 60 else i * 9) * MIN, i % 4 == 0)
        }
        val lanes = (1..8).map { i -> WidgetLane("prj_l$i", "A project with a long name number $i", WIDGET_GLYPHS.elementAt(i), 120 - i * 9) }
        return WidgetSnapshot(
            paired = true,
            updatedAt = now,
            waitingCount = 1284,
            blockingCount = 5,
            noticesCount = 212,
            asks = asks,
            runningCount = 148,
            queuedCount = 37,
            byProject = lanes,
            threads = threads,
            defaultProjectId = "prj_unified",
            projects = listOf(WidgetProject("prj_unified", "Unified Desktop and Mobile Web UX Redesign", "star")) + projects,
        )
    }
}
