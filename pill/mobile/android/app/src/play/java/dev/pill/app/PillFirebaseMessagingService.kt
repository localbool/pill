package dev.pill.app

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Data-only FCM. The relay sends `data = {"v":"1","ct":<envelope>,"h":<hub_id>,"c":<collapse_id or "">,"p":"high|normal|silent"}`.
 * A message from any hub but the paired one is dropped silently; from the paired hub, `ct` is opened with the push
 * key in the Keystore vault and read with [PushPayload.parse], and anything that fails shows "New Pill notification"
 * and nothing else (never the ciphertext, never a guess). [PushDecision] holds the rules.
 */
class PillFirebaseMessagingService : FirebaseMessagingService() {

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        val vault = KeystoreVault.get(this)
        val pairedHub = try {
            vault.get(KeystoreVault.PUSH_HUB_ID)
        } catch (_: Exception) {
            null
        }
        val decision = PushDecision.decide(data["h"], pairedHub, data["p"]) {
            val ct = data["ct"] ?: return@decide null
            val sk = vault.get(KeystoreVault.PUSH_SK) ?: return@decide null
            val deviceId = vault.get(KeystoreVault.PUSH_DEVICE_ID) ?: return@decide null
            PushPayload.parse(PushCrypto.open(sk, pairedHub!!, deviceId, ct))
        }
        when (decision) {
            PushDecision.Drop -> Unit
            PushDecision.Fallback -> PillNotifications.showFallback(this)
            is PushDecision.Dismiss -> decision.collapseId?.let { PillNotifications.cancel(this, it) }
            is PushDecision.Show -> PillNotifications.show(this, decision.payload)
        }
    }

    override fun onNewToken(token: String) {
        try {
            KeystoreVault.get(this).set(KeystoreVault.PUSH_TOKEN, token)
        } catch (_: Exception) {
            // The next pushRegister fetches the token again.
        }
        PillNativePlugin.onPushToken(token)
    }
}
