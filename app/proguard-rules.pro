# Métodos chamados pelas telas web (window.Android.*) não podem ser renomeados nem removidos.
-keepclassmembers class app.precisaodotempo.PonteAndroid {
    @android.webkit.JavascriptInterface <methods>;
}
