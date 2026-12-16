plugins {
    id("com.android.application")
}

// Endereço das telas publicadas no GitHub Pages. Definir em gradle.properties (appUrl=...)
// quando o repositório existir; a prévia local usa http://localhost:5173.
val appUrl: String = (findProperty("appUrl") as String?) ?: "https://USUARIO.github.io/precisao-do-tempo/"

android {
    namespace = "app.precisaodotempo"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "app.precisaodotempo"
        minSdk = 29
        targetSdk = 37
        versionCode = 2
        versionName = "0.1.0-casca"
        buildConfigField("String", "APP_URL", "\"$appUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Instalação direta (sem Play Store): assina com a chave de debug por enquanto.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.13.0")
    implementation("androidx.core:core-ktx:1.19.1")
}
