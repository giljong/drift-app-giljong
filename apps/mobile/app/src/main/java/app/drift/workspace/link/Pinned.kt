package app.drift.workspace.link

import android.annotation.SuppressLint
import okhttp3.OkHttpClient
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

fun sha256(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(b)
fun base64Url(b: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(b)

/** Not the certificate of the QR code: another computer at this address, or this one with a new key. */
class OtherKey : CertificateException("not the computer this phone was added to")
fun otherKey(e: Throwable): Boolean = generateSequence(e) { it.cause }.take(10).any { it is OtherKey }

/**
 * Trusts one certificate: the one whose fingerprint was in the QR code. That is stricter than the
 * usual check, and it does not matter under which address the computer is reached.
 */
@SuppressLint("CustomX509TrustManager")
class PinnedTrust(private val pin: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = chain.firstOrNull() ?: throw CertificateException("no certificate")
        if (!MessageDigest.isEqual(base64Url(sha256(leaf.encoded)).toByteArray(), pin.toByteArray())) throw OtherKey()
    }
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException()
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

fun pinnedClient(pin: String): OkHttpClient {
    val trust = PinnedTrust(pin)
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    return OkHttpClient.Builder()
        .sslSocketFactory(tls.socketFactory, trust)
        .hostnameVerifier { _, _ -> true }
        .followRedirects(false)
        .connectTimeout(4, TimeUnit.SECONDS)
        // The computer says something at least every 15 seconds.
        .readTimeout(40, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
}
