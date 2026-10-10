package expo.modules.glucoselive

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stan podglądu w prywatnych preferencjach aplikacji: adres serwera, teksty i język (z JS), ostatnia odpowiedź z ETag, błąd i token FCM.
 * Token podglądu `ghl1.` jest zaszyfrowany kluczem AES z Android Keystore (klucz nie opuszcza telefonu i nie trafia do kopii zapasowej;
 * po odtworzeniu kopii na innym telefonie odszyfrowanie się nie uda i podgląd wymaga ponownego włączenia).
 */
class LiveStore(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences("glucose_live", Context.MODE_PRIVATE)

  var enabled: Boolean
    get() = prefs.getBoolean("enabled", false)
    set(v) = prefs.edit().putBoolean("enabled", v).apply()

  var apiUrl: String?
    get() = prefs.getString("apiUrl", null)
    set(v) = prefs.edit().putString("apiUrl", v).apply()

  var token: String?
    get() = prefs.getString("token", null)?.let { KeystoreCrypto.decrypt(it) }
    set(v) = prefs.edit().putString("token", v?.let { KeystoreCrypto.encrypt(it) }).apply()

  var stringsJson: String?
    get() = prefs.getString("strings", null)
    set(v) = prefs.edit().putString("strings", v).apply()

  var locale: String?
    get() = prefs.getString("locale", null)
    set(v) = prefs.edit().putString("locale", v).apply()

  var lastJson: String?
    get() = prefs.getString("lastJson", null)
    set(v) = prefs.edit().putString("lastJson", v).apply()

  var etag: String?
    get() = prefs.getString("etag", null)
    set(v) = prefs.edit().putString("etag", v).apply()

  /** ostatnie udane pytanie serwera (ms) */
  var fetchedAt: Long
    get() = prefs.getLong("fetchedAt", 0L)
    set(v) = prefs.edit().putLong("fetchedAt", v).apply()

  /** null, `offline` (serwer nie odpowiada) albo `signed_out` (token odrzucony: telefon wylogowany) */
  var lastError: String?
    get() = prefs.getString("lastError", null)
    set(v) = prefs.edit().putString("lastError", v).apply()

  /** token FCM telefonu; JS przekazuje go serwerowi (PUT /v1/app/device) przy najbliższym uruchomieniu aplikacji */
  var fcmToken: String?
    get() = prefs.getString("fcmToken", null)
    set(v) = prefs.edit().putString("fcmToken", v).apply()

  /** ostatni push od serwera (ms): bez pushy w ostatnich 20 min zapasowe odświeżanie wraca do co minutę */
  var pushAt: Long
    get() = prefs.getLong("pushAt", 0L)
    set(v) = prefs.edit().putLong("pushAt", v).apply()

  /** wyłączenie podglądu: wszystko poza tokenem FCM (należy do telefonu, nie do konta) */
  fun clear() {
    val fcm = fcmToken
    prefs.edit().clear().apply()
    fcmToken = fcm
  }
}

/** AES-256-GCM z kluczem w Android Keystore; zapis = Base64(IV ‖ szyfrogram) */
internal object KeystoreCrypto {
  private const val ALIAS = "glucarehub_live_token_v1"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return gen.generateKey()
  }

  fun encrypt(plain: String): String {
    val c = Cipher.getInstance(TRANSFORMATION)
    c.init(Cipher.ENCRYPT_MODE, key())
    val out = c.iv + c.doFinal(plain.toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(out, Base64.NO_WRAP)
  }

  fun decrypt(stored: String): String? = try {
    val raw = Base64.decode(stored, Base64.NO_WRAP)
    val c = Cipher.getInstance(TRANSFORMATION)
    c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12))
    String(c.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8)
  } catch (e: Exception) {
    null
  }
}
