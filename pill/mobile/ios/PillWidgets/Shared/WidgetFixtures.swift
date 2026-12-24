// Stand-in snapshots: the widget gallery's preview (before the app has synced) and the DEBUG preview gallery's states:
// busy, quiet and full (the wiki's boards draw the same three), and busy with the App lock on. Times are relative to
// `now`.

import Foundation
import PillCore

enum WidgetFixtures {
    static func busy(_ now: Date) -> WidgetSnapshot {
        let ms = now.timeIntervalSince1970 * 1000
        let min = 60_000.0
        return WidgetSnapshot(
            paired: true,
            updatedAt: ms,
            inbox: .init(waitingCount: 4, blockingCount: 1, noticesCount: 3, asks: [
                .init(id: "ask_01", title: "Approve the Redpill release notes for this week", projectId: "prj_pill", projectName: "pill", projectIcon: "code", roleName: "Writer", raisedAt: ms - 12 * min, blocking: true),
                .init(id: "ask_02", title: "Pick a tagline for the landing page", projectId: "prj_site", projectName: "pill.dev site", projectIcon: "page", roleName: "Hive", raisedAt: ms - 3 * 60 * min, blocking: false),
                .init(id: "ask_03", title: "Allow the Calendar integration", projectName: "Home", raisedAt: ms - 26 * 60 * min, blocking: false),
                .init(id: "ask_04", title: "Choose a sandbox size for the nightly build", projectId: "prj_pill", projectName: "pill", projectIcon: "code", roleName: "Workhorse", raisedAt: ms - 2 * 24 * 60 * min, blocking: false),
            ]),
            running: .init(runningCount: 7, queuedCount: 2, byProject: [
                .init(projectId: "prj_pill", projectName: "pill", projectIcon: "code", count: 4),
                .init(projectId: "prj_site", projectName: "pill.dev site", projectIcon: "page", count: 2),
                .init(projectId: "", projectName: "Home", projectIcon: "house", count: 1),
            ], threads: [
                .init(id: "thr_01", title: "Native widgets for iOS and Android", projectId: "prj_pill", projectName: "pill", projectIcon: "code", roleName: "Workhorse", startedAt: ms - 12 * min, isDiscussion: false),
                .init(id: "thr_02", title: "Hive check-in", projectId: "prj_pill", projectName: "pill", projectIcon: "code", roleName: "Hive", startedAt: ms - 30_000, isDiscussion: true),
                .init(id: "thr_03", title: "Landing page hero, second pass", projectId: "prj_site", projectName: "pill.dev site", projectIcon: "page", roleName: "Design Master", startedAt: ms - 48 * min, isDiscussion: false),
                .init(id: "thr_04", title: "Review the sandbox prune change", projectId: "prj_pill", projectName: "pill", projectIcon: "code", roleName: "Reviewer", startedAt: ms - 3 * 60 * min, isDiscussion: false),
                .init(id: "thr_05", title: "Plan the week", projectName: "Home", projectIcon: "house", roleName: "Assistant", startedAt: ms - 5 * min, isDiscussion: false),
            ]),
            capture: .init(defaultProjectId: "prj_pill", assistantName: "Assistant", projects: [
                .init(id: "prj_pill", name: "pill", icon: "code"),
                .init(id: "prj_site", name: "pill.dev site", icon: "page"),
            ])
        )
    }

    static func quiet(_ now: Date) -> WidgetSnapshot {
        var s = WidgetSnapshot(paired: true, updatedAt: now.timeIntervalSince1970 * 1000)
        s.capture = busy(now).capture
        return s
    }

    /// Three-digit counts and long words: the step-downs, the ellipses and the corner mark left out.
    static func full(_ now: Date) -> WidgetSnapshot {
        var s = busy(now)
        let long = "Sign off the quarterly accounting export before the bank reconciliation runs tonight, with the VAT lines checked"
        s.inbox.waitingCount = 128
        s.inbox.blockingCount = 9
        s.inbox.noticesCount = 42
        s.inbox.asks.insert(.init(id: "ask_00", title: long, projectId: "prj_acc", projectName: "pill.dev Accounting and Bookkeeping", projectIcon: "briefcase", roleName: "Assistant", raisedAt: s.updatedAt - 60_000, blocking: true), at: 0)
        s.running.runningCount = 24
        s.running.queuedCount = 11
        s.running.threads.insert(.init(id: "thr_00", title: long, projectId: "prj_acc", projectName: "pill.dev Accounting and Bookkeeping", projectIcon: "briefcase", roleName: "Bookkeeper", startedAt: s.updatedAt - 9 * 24 * 3_600_000, isDiscussion: false), at: 0)
        s.running.byProject.insert(.init(projectId: "prj_acc", projectName: "pill.dev Accounting and Bookkeeping", projectIcon: "briefcase", count: 17), at: 0)
        s.capture.projects.insert(.init(id: "prj_acc", name: "pill.dev Accounting and Bookkeeping", icon: "briefcase"), at: 0)
        s.capture.defaultProjectId = "prj_acc"
        return s
    }

    /// Busy with the App lock on, as the web app writes it: every title and name blank, the rest kept.
    static func locked(_ now: Date) -> WidgetSnapshot {
        var s = busy(now)
        s.redacted = true
        s.inbox.asks = s.inbox.asks.map { .init(id: $0.id, title: "", projectId: $0.projectId, raisedAt: $0.raisedAt, blocking: $0.blocking) }
        s.running.byProject = s.running.byProject.map { .init(projectId: $0.projectId, projectName: "", count: $0.count) }
        s.running.threads = s.running.threads.map { .init(id: $0.id, title: "", projectId: $0.projectId, startedAt: $0.startedAt, isDiscussion: $0.isDiscussion) }
        s.capture.projects = s.capture.projects.map { .init(id: $0.id, name: "") }
        return s
    }
}
