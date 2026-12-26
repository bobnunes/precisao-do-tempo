package app.precisaodotempo

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Widget da tela inicial. Redimensionável de 2x2 a 4x2 (ou maior):
 * pequeno = agora; médio = agora + 3 dias em coluna; grande = agora + 4 dias lado a lado.
 * O fundo é o mesmo cenário das telas, conforme a previsão e se é dia ou noite.
 */
class NimbusWidget : AppWidgetProvider() {

    override fun onUpdate(ctx: Context, gerenciador: AppWidgetManager, ids: IntArray) {
        desenharTodos(ctx)
        // A cada 30 min (updatePeriodMillis) o sistema chama onUpdate: busca a previsão nova.
        AtualizaWidget.agendar(ctx)
    }

    // Toque no símbolo de atualizar: marca "atualizando…" e busca a previsão e os alertas agora.
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == ACAO_ATUALIZAR) {
            WidgetDados.marcarAtualizando(ctx, true)
            desenharTodos(ctx)
            AtualizaWidget.agendar(ctx)
            return
        }
        super.onReceive(ctx, intent)
    }

    override fun onAppWidgetOptionsChanged(ctx: Context, gerenciador: AppWidgetManager, id: Int, opcoes: Bundle) {
        gerenciador.updateAppWidget(id, montar(ctx, opcoes))   // mudou de tamanho
    }

    companion object {
        const val ACAO_ATUALIZAR = "app.precisaodotempo.ATUALIZAR_WIDGET"

        fun desenharTodos(ctx: Context) {
            val g = AppWidgetManager.getInstance(ctx)
            for (id in g.getAppWidgetIds(ComponentName(ctx, NimbusWidget::class.java))) {
                g.updateAppWidget(id, montar(ctx, g.getAppWidgetOptions(id)))
            }
        }

        private fun montar(ctx: Context, opcoes: Bundle?): RemoteViews {
            val tela = WidgetDados.tela(ctx)
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Android 12+: o sistema escolhe o layout que cabe, sem esperar o app.
                RemoteViews(mapOf(
                    SizeF(110f, 100f) to layout(ctx, R.layout.widget_pequeno, tela),
                    SizeF(190f, 100f) to layout(ctx, R.layout.widget_medio, tela),
                    SizeF(260f, 100f) to layout(ctx, R.layout.widget_grande, tela),
                ))
            } else {
                val larg = opcoes?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 0
                val id = when { larg >= 260 -> R.layout.widget_grande; larg >= 190 -> R.layout.widget_medio; else -> R.layout.widget_pequeno }
                layout(ctx, id, tela)
            }
        }

        private fun layout(ctx: Context, layoutId: Int, t: WidgetDados.Tela?): RemoteViews {
            val v = RemoteViews(ctx.packageName, layoutId)
            val abrir = PendingIntent.getActivity(
                ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            v.setOnClickPendingIntent(R.id.w_raiz, abrir)
            val atualizar = PendingIntent.getBroadcast(
                ctx, 1, Intent(ctx, NimbusWidget::class.java).setAction(ACAO_ATUALIZAR),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            v.setOnClickPendingIntent(R.id.w_atualizar, atualizar)
            val atualizando = WidgetDados.atualizando(ctx)

            if (t == null) {
                v.setImageViewResource(R.id.w_fundo, R.drawable.cena_dia_parcial)
                val nome = WidgetDados.nomeDaCidade(ctx)
                v.setTextViewText(R.id.w_cidade, nome ?: "Nimbus")
                v.setTextViewText(R.id.w_temp, "--°")
                v.setTextViewText(R.id.w_resumo, if (nome == null) "Abra o app para escolher a cidade" else "Buscando a previsão…")
                v.setTextViewText(R.id.w_maxmin, "")
                v.setViewVisibility(R.id.w_icone, View.GONE)
                v.setViewVisibility(R.id.w_dias, View.GONE)
                v.setViewVisibility(R.id.w_alerta, View.GONE)
                return v
            }

            val cena = ctx.resources.getIdentifier(t.cena, "drawable", ctx.packageName)
            v.setImageViewResource(R.id.w_fundo, if (cena != 0) cena else R.drawable.cena_dia_parcial)
            v.setTextViewText(R.id.w_cidade, t.cidade)
            v.setTextViewText(R.id.w_temp, "${t.temp}°")
            v.setTextViewText(R.id.w_resumo, t.resumo)
            v.setTextViewText(R.id.w_maxmin, "Máx ${t.max}°  Mín ${t.min}°")
            v.setImageViewResource(R.id.w_icone, t.icone)
            v.setViewVisibility(R.id.w_icone, View.VISIBLE)
            if (atualizando) {
                v.setTextViewText(R.id.w_hora, "atualizando…")
            } else if (t.atualizado > 0) {
                v.setTextViewText(R.id.w_hora, SimpleDateFormat("HH:mm", Locale.forLanguageTag("pt-BR")).format(Date(t.atualizado)))
            }

            // próximo alerta (uma linha no pé); com alerta, o resumo encolhe para uma linha
            val al = t.alerta
            if (al != null) {
                v.setViewVisibility(R.id.w_alerta, View.VISIBLE)
                v.setTextViewText(R.id.w_alerta_texto, al.texto)
                v.setInt(R.id.w_alerta_marca, "setColorFilter", al.cor)
                v.setInt(R.id.w_resumo, "setMaxLines", 1)
            } else {
                v.setViewVisibility(R.id.w_alerta, View.GONE)
                v.setInt(R.id.w_resumo, "setMaxLines", 2)
            }

            // dias (os layouts médio e grande têm 3 ou 4 posições; o pequeno não tem)
            val posicoes = listOf(
                Triple(R.id.w_d1, R.id.w_d1_nome, Pair(R.id.w_d1_ico, R.id.w_d1_temp)),
                Triple(R.id.w_d2, R.id.w_d2_nome, Pair(R.id.w_d2_ico, R.id.w_d2_temp)),
                Triple(R.id.w_d3, R.id.w_d3_nome, Pair(R.id.w_d3_ico, R.id.w_d3_temp)),
                Triple(R.id.w_d4, R.id.w_d4_nome, Pair(R.id.w_d4_ico, R.id.w_d4_temp)),
            )
            val quantas = when (layoutId) { R.layout.widget_grande -> 4; R.layout.widget_medio -> 3; else -> 0 }
            posicoes.forEachIndexed { i, (bloco, nome, outros) ->
                if (i >= quantas) return@forEachIndexed
                val d = t.dias.getOrNull(i)
                if (d == null) { v.setViewVisibility(bloco, View.GONE); return@forEachIndexed }
                v.setViewVisibility(bloco, View.VISIBLE)
                v.setTextViewText(nome, d.abrev)
                v.setImageViewResource(outros.first, d.icone)
                v.setTextViewText(outros.second, "${d.max}° ${d.min}°")
            }
            return v
        }
    }
}

/** Busca a previsão (Open-Meteo) e os avisos (INMET) da cidade salva e redesenha os widgets. */
class AtualizaWidget(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val ok = runCatching { WidgetDados.baixar(applicationContext) }.getOrDefault(false)
        WidgetDados.marcarAtualizando(applicationContext, false)
        NimbusWidget.desenharTodos(applicationContext)                             // o INMET pode demorar: a previsão não espera
        runCatching { WidgetDados.baixarAvisos(applicationContext) }.getOrNull()   // sem alertas novos, mantém os salvos
        NimbusWidget.desenharTodos(applicationContext)
        return if (ok || WidgetDados.cidadeId(applicationContext) == null) Result.success() else Result.retry()
    }

    companion object {
        fun agendar(ctx: Context) {
            val pedido = OneTimeWorkRequestBuilder<AtualizaWidget>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(ctx).enqueueUniqueWork("atualiza-widget", ExistingWorkPolicy.REPLACE, pedido)
        }
    }
}
