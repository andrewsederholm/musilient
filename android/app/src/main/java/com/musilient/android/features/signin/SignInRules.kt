package com.musilient.android.features.signin

import com.musilient.android.core.api.ApiError
import com.musilient.android.core.auth.Address
import com.musilient.android.design.L
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder

/** An invite link: the server it came from and the code. */
internal data class SignInInvite(val base: String, val code: String)

/** What a `musilient://oidc/callback` handoff carried: a one-time code, or why not. */
internal data class OidcHandoff(val code: String?, val error: String?)

/** Pure rules of the sign-in flow (validation, messages, invite links). No UI, no network. */
internal object SignInRules {
    /** What the server form found wrong (mobile/App.js ServerForm.submit), null when it may probe. */
    fun serverFormError(main: String, home: String): String? {
        val m = main.trim()
        if (m.isEmpty()) return L("Enter the address of your Musilient server.")
        if (Address.candidates(m).isEmpty()) return L("That server address doesn’t look right. Try something like music.example.com.")
        val h = home.trim()
        if (h.isNotEmpty() && Address.candidates(h).isEmpty()) return L("That home address doesn’t look right. Try something like 192.168.1.10:8080.")
        return null
    }

    fun noServerMessage(typed: String): String {
        val host = Address.candidates(typed).firstOrNull()?.let(::hostLabel) ?: typed
        return L("No Musilient server answered at {host}. Check the address, and that the phone can reach it.", "host" to host)
    }

    /** `hostLabel` in web/src/api/address.js: no scheme, no path. */
    fun hostLabel(url: String): String {
        val s = url.substringAfter("://", url)
        return s.substringBefore('/')
    }

    /** ChangePassword.submit in web/src/App.jsx. */
    fun newPasswordError(pw: String, again: String): String? {
        if (pw.length < 8) return L("Use 8 characters or more.")
        if (pw != again) return L("The two passwords differ.")
        return null
    }

    /** The text the web shows for a failed call (`${status}: ${error}`, or "You’re offline"). */
    fun message(error: Throwable): String = when (error) {
        is ApiError.Offline -> L("You’re offline")
        is ApiError.Http -> if (error.error.isEmpty()) "${error.status}" else "${error.status}: ${error.error.take(180)}"
        is ApiError.Unauthorized -> "401: unauthorized"
        is ApiError.PasswordChangeRequired -> "403: ${ApiError.PASSWORD_CHANGE}"
        else -> error.message ?: error.toString()
    }

    /**
     * An invite link (`<base>/?invite=<code>`). `musilient://host[:port]/?invite=` (the app's own
     * scheme, for links that should open the app) picks http or https by the address rules.
     */
    fun invite(url: String): SignInInvite? {
        val u = runCatching { URI(url.trim()) }.getOrNull() ?: return null
        val code = u.rawQuery?.split('&')
            ?.firstOrNull { it.substringBefore('=') == "invite" }
            ?.substringAfter('=', "")
            ?.let { runCatching { URLDecoder.decode(it, "UTF-8") }.getOrNull() }
            ?.takeIf { it.isNotEmpty() } ?: return null
        val host = u.host ?: return null
        val hostPort = host + if (u.port == -1) "" else ":${u.port}"
        val base = when (u.scheme?.lowercase()) {
            "http", "https" -> Address.normalise("${u.scheme}://$hostPort")
            SCHEME -> Address.candidates(hostPort).firstOrNull()
            else -> null
        } ?: return null
        return SignInInvite(base, code)
    }

    /** The app's own link scheme (see Requests: manifest intent-filter). */
    const val SCHEME = "musilient"

    /**
     * The SSO start URL: the provider's sign-in page. `kind=phone` is what makes the server
     * bounce the browser back to `musilient://oidc/callback` instead of a web page.
     */
    fun oidcStartUrl(base: String, device: String): String =
        base.trimEnd('/') + "/api/auth/oidc/start?device=" +
            URLEncoder.encode(device, "UTF-8") + "&kind=phone"

    /**
     * The SSO handoff the browser bounces back: `musilient://oidc/callback?oidc=<code>` on
     * success, `?oidc_error=<code>` when the server could not complete. Null for any other URL.
     */
    fun oidcHandoff(url: String): OidcHandoff? {
        val u = runCatching { URI(url.trim()) }.getOrNull() ?: return null
        if (!u.scheme.equals(SCHEME, true) || !u.host.equals("oidc", true)) return null
        fun param(name: String): String? = u.rawQuery?.split('&')
            ?.firstOrNull { it.substringBefore('=') == name }
            ?.substringAfter('=', "")
            ?.let { runCatching { URLDecoder.decode(it, "UTF-8") }.getOrNull() }
            ?.takeIf { it.isNotEmpty() }
        val code = param("oidc")
        val error = param("oidc_error")
        return if (code != null || error != null) OidcHandoff(code, error) else null
    }

    /** The message for an `oidc_error` code — the web's SSO_ERRORS, word for word. */
    fun oidcErrorMessage(code: String): String = when (code) {
        "pending" -> L("Your account is waiting for approval. You can sign in once you have been let in.")
        "expired" -> L("That sign-in took too long. Please try again.")
        "unavailable" -> L("The sign-in service didn’t answer. Try again in a minute.")
        else -> L("Signing in didn’t work. Try again, or log in with your password.")
    }
}
