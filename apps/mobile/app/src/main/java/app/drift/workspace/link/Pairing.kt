package app.drift.workspace.link

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.TimeUnit

/** What the QR code on the computer says. */
data class PairingLink(val addresses: List<String>, val pin: String, val code: String, val name: String, val host: String = "") {
    companion object {
        /** null: not a code of Drift. */
        fun parse(raw: String): PairingLink? {
            val u = runCatching { URI(raw.trim()) }.getOrNull() ?: return null
            if (u.scheme != "drift" || u.host != "pair") return null
            val q = (u.rawQuery ?: return null).split("&").associate { it.substringBefore("=") to URLDecoder.decode(it.substringAfter("=", ""), "UTF-8") }
            if (q["v"] != PROTOCOL.toString()) return null
            val addresses = q["a"].orEmpty().split(",").filter { Regex("""[\w.\-]+:\d{2,5}""").matches(it) }
            val pin = q["p"].orEmpty()
            val code = q["c"].orEmpty()
            if (addresses.isEmpty() || pin.length != 43 || code.length < 16) return null
            return PairingLink(addresses, pin, code, q["n"].orEmpty().take(60), q["i"].orEmpty().take(64))
        }
    }
}

/** Asks the computer to add this phone. The user says yes there, comparing `check`. */
class Pairing(private val link: PairingLink, private val phone: String, private val client: OkHttpClient = pinnedClient(link.pin)) {
    private val nonce = base64Url(ByteArray(18).also { SecureRandom().nextBytes(it) })
    val check: String = checkNumber(link.code, nonce)

    suspend fun run(): Pc = withContext(Dispatchers.IO) {
        val body = buildJsonObject { put("v", PROTOCOL); put("code", link.code); put("nonce", nonce); put("name", phone) }.toString()
        val slow = client.newBuilder().readTimeout(100, TimeUnit.SECONDS).build()
        var last: IOException = LinkError("offline")
        for (a in link.addresses) {
            val call = slow.newCall(Request.Builder().url("https://$a/pair").post(body.toRequestBody(PcLink.JSON)).build())
            val guard = currentCoroutineContext().job.invokeOnCompletion { call.cancel() }
            try {
                call.execute().use { res ->
                    val r = runCatching { json.parseToJsonElement(res.body.string()).jsonObject }.getOrNull()
                    val token = r?.get("token")?.jsonPrimitive?.contentOrNull ?: throw LinkError(r?.get("error")?.jsonPrimitive?.contentOrNull ?: "http_${res.code}")
                    return@withContext Pc(
                        id = UUID.randomUUID().toString(), name = r["name"]?.jsonPrimitive?.contentOrNull ?: link.name,
                        addresses = (listOf(a) + link.addresses).distinct(), pin = link.pin, token = token, level = r["level"]?.jsonPrimitive?.contentOrNull ?: "view", host = link.host,
                    )
                }
            } catch (e: LinkError) {
                throw e
            } catch (e: IOException) {
                last = e
            } finally {
                guard.dispose()
            }
        }
        throw if (last is LinkError) last else LinkError("offline")
    }

    companion object {
        fun checkNumber(code: String, nonce: String): String =
            ((ByteBuffer.wrap(sha256("$code:$nonce".toByteArray())).int.toLong() and 0xffffffffL) % 10_000).toString().padStart(4, '0')
    }
}
