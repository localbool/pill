package dev.pill.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager

/**
 * Before Android 12 a notification action cannot require an unlocked device by itself, so Approve / Decline land here
 * first: an invisible activity that asks for the keyguard to be dismissed and only then hands the answer to
 * [QuickApproveReceiver]. Cancelling the unlock sends nothing.
 */
class QuickApproveUnlockActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent?.action != PillNotifications.ACTION_ANSWER) {
            finish()
            return
        }
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
        }
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard == null || !keyguard.isKeyguardLocked) {
            forward()
            return
        }
        keyguard.requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = forward()
                override fun onDismissCancelled() = finish()
                override fun onDismissError() = finish()
            },
        )
    }

    private fun forward() {
        val answer = Intent(this, QuickApproveReceiver::class.java)
            .setAction(PillNotifications.ACTION_ANSWER)
            .putExtras(intent)
        sendBroadcast(answer)
        finish()
    }
}
