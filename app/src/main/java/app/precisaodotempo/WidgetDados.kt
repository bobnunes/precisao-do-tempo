package app.precisaodotempo

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalTime
import java.time.ZoneId

/**
 * Dados que o widget mostra, tirados da previsão do INMET (mesmo JSON que as telas usam).
 * Guardados em SharedPreferences: a cidade vem das telas (ponte JS) e a previsão vem das telas
 * ou da atualização automática (AtualizaWidget).
 */
object WidgetDados {
    private const val PREFS = "pdt"
    private const val CIDADE = "widget_cidade"      // {"id":..., "nome":..., "uf":...}
    private const val PREVISAO = "widget_previsao"  // JSON do INMET para a cidade (sem a chave do código IBGE)
    private const val QUANDO = "widget_quando"
    private val FUSO: ZoneId = ZoneId.of("America/Sao_Paulo")

    data class Periodo(val nome: String, val max: Int, val min: Int, val resumo: String, val icone: Bitmap?)
    data class Dia(val abrev: String, val max: Int, val min: Int, val icone: Bitmap?)
    data class Tela(
        val cidade: String, val uf: String, val temp: Int, val max: Int, val min: Int,
        val resumo: String, val icone: Bitmap?, val cena: String, val dias: List<Dia>, val atualizado: Long,
    )

    fun salvar(ctx: Context, cidadeJson: String?, previsaoJson: String?) {
        val e = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (cidadeJson != null) e.putString(CIDADE, cidadeJson)
        if (previsaoJson != null) e.putString(PREVISAO, previsaoJson).putLong(QUANDO, System.currentTimeMillis())
        e.apply()
    }

    fun cidadeId(ctx: Context): String? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(CIDADE, null)
            ?.let { runCatching { JSONObject(it).get("id").toString() }.getOrNull() }

    /** Baixa a previsão do INMET para a cidade salva. Roda fora da thread principal. */
    fun baixar(ctx: Context): Boolean {
        val id = cidadeId(ctx) ?: return false
        val con = URL("https://apiprevmet3.inmet.gov.br/previsao/$id").openConnection() as HttpURLConnection
        con.connectTimeout = 10_000; con.readTimeout = 15_000
        con.setRequestProperty("User-Agent", "Nimbus/${BuildConfig.VERSION_NAME} (Android; widget)")
        return try {
            if (con.responseCode != 200) return false
            val corpo = con.inputStream.bufferedReader().use { it.readText() }
            val prev = JSONObject(corpo).optJSONObject(id) ?: return false
            salvar(ctx, null, prev.toString())
            true
        } finally { con.disconnect() }
    }

    fun tela(ctx: Context): Tela? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val cidade = p.getString(CIDADE, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        val prev = p.getString(PREVISAO, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        val datas = prev.keys().asSequence().toList().sortedBy { d -> d.split("/").let { "${it[2]}${it[1]}${it[0]}" } }
        if (datas.isEmpty()) return null
        val hoje = prev.getJSONObject(datas[0])
        val periodos = listOf("manha" to "Manhã", "tarde" to "Tarde", "noite" to "Noite")
            .mapNotNull { (k, nome) -> hoje.optJSONObject(k)?.let { k to periodo(nome, it) } }.toMap()
        val agora = LocalTime.now(FUSO)
        val chave = if (agora.hour < 12) "manha" else if (agora.hour < 18) "tarde" else "noite"
        val atual = periodos[chave] ?: periodos.values.firstOrNull() ?: periodo("Hoje", hoje)
        val base = hoje.optJSONObject("manha") ?: hoje.optJSONObject("tarde") ?: hoje.optJSONObject("noite") ?: hoje
        val todos = periodos.values.ifEmpty { listOf(atual) }
        val noite = ehNoite(agora, base.optString("nascer"), base.optString("ocaso"))

        val dias = datas.drop(1).take(4).map { d ->
            val o = prev.getJSONObject(d)
            val partes = listOf("manha", "tarde", "noite").mapNotNull { o.optJSONObject(it) }.ifEmpty { listOf(o) }
            val ref = o.optJSONObject("tarde") ?: o.optJSONObject("manha") ?: o
            Dia(
                abrev = ref.optString("dia_semana").split("-")[0].take(3).replaceFirstChar { it.uppercase() },
                max = partes.maxOf { it.optInt("temp_max") }, min = partes.minOf { it.optInt("temp_min") },
                icone = icone(ref.optString("icone")),
            )
        }
        return Tela(
            cidade = cidade.optString("nome"), uf = cidade.optString("uf"),
            temp = atual.max, max = todos.maxOf { it.max }, min = todos.minOf { it.min },
            resumo = atual.resumo, icone = atual.icone,
            cena = "cena_${if (noite) "noite" else "dia"}_${cenario(atual.resumo)}",
            dias = dias, atualizado = p.getLong(QUANDO, 0),
        )
    }

    private fun periodo(nome: String, o: JSONObject) =
        Periodo(nome, o.optInt("temp_max"), o.optInt("temp_min"), o.optString("resumo"), icone(o.optString("icone")))

    private fun icone(dataUrl: String): Bitmap? = runCatching {
        val b = Base64.decode(dataUrl.substringAfter("base64,"), Base64.DEFAULT)
        BitmapFactory.decodeByteArray(b, 0, b.size)
    }.getOrNull()

    /** Mesma regra das telas (web/app.js, CENARIOS): a ordem importa, o mais forte vence. */
    fun cenario(resumo: String): String {
        val t = resumo.lowercase()
        val regras = listOf(
            Regex("granizo|trovoada") to "tempestade",
            Regex("neve|nevoeiro|n[eé]voa") to "neblina",
            Regex("pancada") to "chuva_forte",
            Regex("chuv") to "chuvoso",
            Regex("geada") to "ensolarado",
            Regex("parcialmente|poucas nuvens|muitas nuvens") to "parcial",
            Regex("encoberto|nublado") to "nublado",
            Regex("claro") to "ensolarado",
        )
        return regras.firstOrNull { it.first.containsMatchIn(t) }?.second ?: "parcial"
    }

    private fun ehNoite(agora: LocalTime, nascer: String, ocaso: String): Boolean {
        fun min(s: String) = Regex("(\\d{1,2})h(\\d{2})").find(s)?.destructured?.let { (h, m) -> h.toInt() * 60 + m.toInt() }
        val a = agora.hour * 60 + agora.minute
        return a < (min(nascer) ?: 360) || a >= (min(ocaso) ?: 1080)
    }
}
