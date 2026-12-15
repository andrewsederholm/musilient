package com.musilient.android.core.storage

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.core.content.edit
import com.musilient.android.core.model.MusilientJson
import kotlinx.serialization.KSerializer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Small secret values (token, server key): the iOS Keychain's role. */
interface SecureStore {
    fun load(key: String): String?
    fun save(key: String, value: String)
    fun delete(key: String)
}

fun <T> SecureStore.loadJson(key: String, serializer: KSerializer<T>): T? =
    load(key)?.let { runCatching { MusilientJson.decodeFromString(serializer, it) }.getOrNull() }

fun <T> SecureStore.saveJson(key: String, serializer: KSerializer<T>, value: T) =
    save(key, MusilientJson.encodeToString(serializer, value))

/**
 * AES-256-GCM with a non-exportable Android Keystore key; ciphertext in private
 * SharedPreferences. Device-only (not in backups: see backup rules). Usable while locked,
 * so background playback can still read the token. A value that no longer decrypts
 * (key wiped, restored from another device) reads as absent.
 */
class KeystoreSecureStore(private val prefs: SharedPreferences) : SecureStore {
    constructor(context: Context) : this(context.getSharedPreferences("musilient.secure", Context.MODE_PRIVATE))

    // Set once the keystore fails to decrypt a value this store wrote: from then on
    // saves go plaintext (persisted, so every later launch agrees) and the keystore
    // is never consulted again. Without this, a device whose key won't decrypt drops
    // the session on every launch — the user signs in forever.
    @Volatile private var plaintextMode = prefs.getBoolean(PT_FLAG, false)

    override fun load(key: String): String? {
        val stored = prefs.getString(key, null) ?: return null
        return when {
            plaintextMode -> stored.removePrefix(PT_PREFIX)
            stored.startsWith(KS_PREFIX) -> readKeystore(key, stored.removePrefix(KS_PREFIX))
            stored.startsWith(PT_PREFIX) -> stored.removePrefix(PT_PREFIX)
            // Values written before the fallback existed are always keystore ciphertext.
            else -> readKeystore(key, stored)
        }
    }

    private fun readKeystore(key: String, encoded: String): String? =
        runCatching { decrypt(encoded) }
            .onFailure {
                plaintextMode = true
                prefs.edit { putBoolean(PT_FLAG, true) }
                Log.w(TAG, "load('$key'): keystore decrypt failed; storing plaintext from now on", it)
            }
            .getOrNull()

    override fun save(key: String, value: String) {
        val encoded = if (plaintextMode) null else runCatching { encrypt(value) }
            .onFailure {
                plaintextMode = true
                prefs.edit { putBoolean(PT_FLAG, true) }
                Log.w(TAG, "save('$key'): keystore encrypt failed; storing plaintext", it)
            }
            .getOrNull()
        prefs.edit { putString(key, if (encoded != null) KS_PREFIX + encoded else PT_PREFIX + value) }
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val out = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): String {
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_LEN))
        return String(cipher.doFinal(bytes, IV_LEN, bytes.size - IV_LEN), Charsets.UTF_8)
    }

    override fun delete(key: String) = prefs.edit { remove(key) }

    @Synchronized
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private companion object {
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALIAS = "musilient.secure.v1"
        private const val TRANSFORM = "AES/GCM/NoPadding"
        private const val IV_LEN = 12
        private const val TAG = "MusilientSecure"

        // Stored-value markers. "ks1:" is keystore-encrypted ciphertext; "pt1:" is the
        // plaintext fallback save() uses when the keystore misbehaves on a device.
        // PT_FLAG records that fallback in the same prefs file, so every launch of a
        // keystore-broken device agrees to skip the keystore instead of re-failing.
        private const val KS_PREFIX = "ks1:"
        private const val PT_PREFIX = "pt1:"
        private const val PT_FLAG = "musilient.secure.plaintext"
    }
}
