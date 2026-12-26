package app.precisaodotempo

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.File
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
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import android.widget.FrameLayout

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

    /** Pedido de permissão para notificar (Android 13+); a resposta volta para as telas. */
    private val pedirNotificacao = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { avisarTelasPermissao() }

    private fun avisarTelasPermissao() {
        web.evaluateJavascript("window.aoMudarPermissaoNotificacoes && aoMudarPermissaoNotificacoes()", null)
    }

    /** Pede a permissão; se o Android já não mostra o pedido (negado duas vezes), abre os ajustes do app. */
    fun pedirPermissaoNotificacoes() = runOnUiThread {
        val prefs = getSharedPreferences("pdt", MODE_PRIVATE)
        val pedidos = prefs.getInt("notif_pedidos", 0)
        val semPermissao = Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (semPermissao && pedidos < 2) {
            prefs.edit().putInt("notif_pedidos", pedidos + 1).apply()
            pedirNotificacao.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        }
    }

    /** Recebe a imagem gerada pelas telas (data URL) e abre o menu de compartilhar do Android. */
    fun compartilharImagem(dataUrl: String, texto: String) {
        val bytes = Base64.decode(dataUrl.substringAfter("base64,"), Base64.DEFAULT)
        val pasta = File(cacheDir, "compartilhar").apply { mkdirs() }
        val arq = File(pasta, "previsao-nimbus.png").apply { writeBytes(bytes) }
        val uri = FileProvider.getUriForFile(this, "$packageName.arquivos", arq)
        val envio = Intent(Intent.ACTION_SEND).apply {
            type = "image/png"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_TEXT, texto)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runOnUiThread { startActivity(Intent.createChooser(envio, "Compartilhar a previsão")) }
    }

    override fun onResume() {
        super.onResume()
        // Voltando dos ajustes do Android, as telas mostram se a permissão mudou.
        if (::web.isInitialized) avisarTelasPermissao()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        // O Android novo desenha o app por baixo da barra de status e da barra de navegação;
        // a moldura recua o conteúdo para o título não ficar sob o relógio.
        val moldura = FrameLayout(this).apply { addView(web) }
        ViewCompat.setOnApplyWindowInsetsListener(moldura) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(moldura)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true          // localStorage: cidade, favoritas e cache offline
            setGeolocationEnabled(true)
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString Nimbus/${BuildConfig.VERSION_NAME}"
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

        // Notificações (1.3.0): canais, verificações em segundo plano e, na primeira vez, o pedido de permissão.
        Notificacoes.criarCanais(this)
        Notificacoes.agendar(this)
        val prefs = getSharedPreferences("pdt", MODE_PRIVATE)
        if (Build.VERSION.SDK_INT >= 33 && !prefs.getBoolean("notif_pediu_inicio", false) &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            prefs.edit().putBoolean("notif_pediu_inicio", true).putInt("notif_pedidos", 1).apply()
            pedirNotificacao.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }
}

/** Funções que as telas web chamam como window.Android.xxx(). */
class PonteAndroid(private val atividade: MainActivity) {
    private val contexto: Context = atividade.applicationContext

    /** As telas mandam as favoritas; a verificação de avisos em segundo plano (Fase 3) lê daqui. */
    @JavascriptInterface
    fun salvarFavoritas(json: String) {
        contexto.getSharedPreferences("pdt", Context.MODE_PRIVATE)
            .edit().putString("favoritas", json).apply()
    }

    @JavascriptInterface
    fun versaoCasca(): String = BuildConfig.VERSION_NAME

    /** As telas mandam a cidade e as coordenadas a cada atualização; o widget busca a previsão e redesenha (APK 1.5.0). */
    @JavascriptInterface
    fun atualizarWidgetCidade(cidadeJson: String, lat: Double, lon: Double) {
        WidgetDados.salvarCidade(contexto, cidadeJson, lat, lon)
        NimbusWidget.desenharTodos(contexto)
        AtualizaWidget.agendar(contexto)
    }

    /** Coordenadas da cidade aberta, para o aviso de chuva chegando. */
    @JavascriptInterface
    fun salvarLocal(lat: Double, lon: Double) = Notificacoes.salvarLocal(contexto, lat, lon)

    @JavascriptInterface
    fun lerNotificacoes(): String = Notificacoes.estadoJson(contexto)

    @JavascriptInterface
    fun configurarNotificacoes(json: String) {
        Notificacoes.salvarConfig(contexto, json)
        val c = Notificacoes.config(contexto)
        if ((c.alertas || c.chuva || c.manha || c.umidade || c.mudanca) && !Notificacoes.permitido(contexto)) atividade.pedirPermissaoNotificacoes()
    }

    @JavascriptInterface
    fun pedirPermissaoNotificacoes() = atividade.pedirPermissaoNotificacoes()

    @JavascriptInterface
    fun notificacaoTeste() {
        if (Notificacoes.permitido(contexto)) Notificacoes.teste(contexto) else atividade.pedirPermissaoNotificacoes()
    }

    @JavascriptInterface
    fun compartilharImagem(dataUrl: String, texto: String) = atividade.compartilharImagem(dataUrl, texto)

    /** Avisos do INMET que atingem a cidade (já filtrados pelas telas). */
    @JavascriptInterface
    fun atualizarAvisosWidget(avisosJson: String) {
        WidgetDados.salvarAvisos(contexto, avisosJson)
        NimbusWidget.desenharTodos(contexto)
    }
}
