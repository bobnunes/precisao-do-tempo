package app.precisaodotempo

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

/**
 * Casca Android: mostra as telas publicadas (BuildConfig.APP_URL) numa WebView.
 * Publicar o site atualiza o app sem reinstalar. Ver docs/03_arquitetura_hibrida.md.
 */
class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private var pedidoGps: Pair<String, GeolocationPermissions.Callback>? = null

    private val pedirLocalizacao = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { concedida ->
        pedidoGps?.let { (origem, callback) -> callback.invoke(origem, concedida, false) }
        pedidoGps = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        setContentView(web)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true          // localStorage: cidade, favoritas e cache offline
            setGeolocationEnabled(true)
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString PrecisaoDoTempo/${BuildConfig.VERSION_NAME}"
        }
        web.addJavascriptInterface(PonteAndroid(this), "Android")

        web.webViewClient = object : WebViewClient() {
            // Links externos (ex.: portal do INMET) abrem no navegador do celular.
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url
                if (url.host == Uri.parse(BuildConfig.APP_URL).host) return false
                startActivity(Intent(Intent.ACTION_VIEW, url))
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(
                origin: String, callback: GeolocationPermissions.Callback
            ) {
                val temPermissao = ContextCompat.checkSelfPermission(
                    this@MainActivity, Manifest.permission.ACCESS_COARSE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED
                if (temPermissao) {
                    callback.invoke(origin, true, false)
                } else {
                    pedidoGps = origin to callback
                    pedirLocalizacao.launch(Manifest.permission.ACCESS_COARSE_LOCATION)
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(BuildConfig.APP_URL)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }
}

/** Funções que as telas web chamam como window.Android.xxx(). */
class PonteAndroid(private val contexto: Context) {

    /** As telas mandam as favoritas; a verificação de avisos em segundo plano (Fase 3) lê daqui. */
    @JavascriptInterface
    fun salvarFavoritas(json: String) {
        contexto.getSharedPreferences("pdt", Context.MODE_PRIVATE)
            .edit().putString("favoritas", json).apply()
    }

    @JavascriptInterface
    fun versaoCasca(): String = BuildConfig.VERSION_NAME
}
