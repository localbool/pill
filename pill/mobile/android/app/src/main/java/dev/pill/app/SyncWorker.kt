package dev.pill.app

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay

/**
 * A periodic wake to catch up in the back (Mobile M7A). Pill's copy of the workspace is the page's (`@pill/sync`, in the
 * web view): woken with the page still loaded (the app in the back, its process alive), the page is told to check its
 * line and catch up (`pillsyncwake`), and given `STAY_MS` to, saving as it hears. With no page loaded there is nothing
 * to catch up here: the wakes stop until the app is opened again, and the page catches up on its own then.
 */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (PillNativePlugin.wakeSync()) {
            delay(BackgroundSync.STAY_MS)
        } else {
            // No page (the process started for this alone, or the app signed out and closed): no more wakes until the
            // app is next opened, which schedules them again (`PillNativePlugin.load`).
            BackgroundSync.cancel(applicationContext)
        }
        return Result.success()
    }
}

object BackgroundSync {
    /** One periodic wake, by name: scheduling it again keeps the one there. */
    const val WORK_NAME = "dev.pill.app.sync"
    /** As often as WorkManager allows (15 minutes); Android decides when, around the device's own sleep. */
    const val EVERY_MINUTES = 15L
    /** How long a wake keeps the worker up for the page to catch up. */
    const val STAY_MS = 20_000L

    fun request(): PeriodicWorkRequest =
        PeriodicWorkRequestBuilder<SyncWorker>(EVERY_MINUTES, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()

    fun schedule(context: Context) {
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request())
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }
}
