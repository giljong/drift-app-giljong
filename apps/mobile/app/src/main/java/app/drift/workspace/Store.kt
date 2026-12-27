package app.drift.workspace

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import app.drift.workspace.link.Pc
import app.drift.workspace.link.Snapshot
import app.drift.workspace.link.json
import app.drift.workspace.team.TeamAccount
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

val ALERT_KINDS = listOf("approval", "question", "qa", "needsUser", "done", "failed", "handoff", "limit", "origin", "team", "connection")

@Serializable
data class Settings(
    /** Stay connected and notify while the app is closed. */
    val background: Boolean = true,
    val off: Set<String> = setOf("handoff"),
    val lock: Boolean = false,
    /** Computer, folder and AI of the last task made here. */
    val lastPc: String = "", val lastFolder: String = "", val lastProfile: String = "", val lastMode: String = "",
    /** The newest version of this app the user was told of. */
    val toldVersion: String = "",
    /** The project on screen: its computer and folder. Empty: all of them. */
    val projectPc: String = "", val projectDir: String = "",
)

@Serializable data class Saved(val pcs: List<Pc> = emptyList(), val settings: Settings = Settings(), val team: TeamAccount? = null)

/**
 * Everything this phone keeps. Tokens and what it knows of the tasks are encrypted with a key that
 * never leaves the phone's key store, and are not part of any backup.
 */
class Store(context: Context) {
    private val dir = File(context.noBackupFilesDir, "drift").apply { mkdirs() }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
            )
        }.generateKey()
    }

    @Synchronized private fun write(name: String, text: String) {
        val c = Cipher.getInstance(MODE).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val tmp = File(dir, "$name.tmp")
        tmp.writeBytes(c.iv + c.doFinal(text.toByteArray()))
        tmp.renameTo(File(dir, name))
    }

    @Synchronized private fun read(name: String): String? = runCatching {
        val b = File(dir, name).takeIf { it.exists() }?.readBytes() ?: return null
        val c = Cipher.getInstance(MODE).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, IV)) }
        String(c.doFinal(b, IV, b.size - IV))
    }.getOrNull()

    fun load(): Saved = read("app")?.let { runCatching { json.decodeFromString<Saved>(it) }.getOrNull() } ?: Saved()
    fun save(s: Saved) = write("app", json.encodeToString(s))
    fun snapshot(pc: String): Snapshot = read("pc-$pc")?.let { runCatching { json.decodeFromString<Snapshot>(it) }.getOrNull() } ?: Snapshot()
    fun saveSnapshot(pc: String, s: Snapshot) = write("pc-$pc", json.encodeToString(s))
    fun forget(pc: String) { File(dir, "pc-$pc").delete() }

    private companion object {
        const val ALIAS = "drift"
        const val MODE = "AES/GCM/NoPadding"
        const val IV = 12
    }
}
