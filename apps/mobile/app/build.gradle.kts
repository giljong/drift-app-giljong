import java.util.Properties

plugins {
    alias(libs.plugins.android)
    alias(libs.plugins.kotlin)
    alias(libs.plugins.compose)
    alias(libs.plugins.serialization)
}

// The key the app is signed with stays out of the repository. An update installs only over an app
// signed with the same one, so whoever distributes the app keeps it. See README.md.
val signing = Properties().apply {
    val f = rootProject.file("keystore/keystore.properties")
    if (f.exists()) f.inputStream().use(::load)
}

android {
    namespace = "app.drift.workspace"
    compileSdk = 36
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "app.drift.workspace.mobile"
        minSdk = 29
        targetSdk = 36
        versionCode = 13
        versionName = "1.0.0-beta.13"
        // Where new versions are, and the public half of the key their checksums are signed with (scripts/beta-sums.mjs).
        buildConfigField("String", "UPDATE_REPO", "\"giljong/drift-app-giljong\"")
        buildConfigField("String", "UPDATE_KEY", "\"MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjJv+PlXme6kVQJWiMFZbC2pK8VBR1pbeq+Ft+A79ebtULjVdqs+BMu8SH/9TOWoKB5Er5Z3vibb1//czwF63cg==\"")
    }
    signingConfigs {
        if (signing.isNotEmpty()) create("release") {
            storeFile = rootProject.file("keystore/${signing.getProperty("file")}")
            storePassword = signing.getProperty("password")
            keyAlias = signing.getProperty("alias")
            keyPassword = signing.getProperty("password")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging.resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    lint {
        // The certificate is pinned from the QR code instead (link/Pinned.kt).
        disable += setOf("CustomX509TrustManager", "BadHostnameVerifier")
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.icons)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.lifecycle.process)
    implementation(libs.coroutines)
    implementation(libs.serialization)
    implementation(libs.okhttp)
    implementation(libs.zxing)
    implementation(libs.biometric)
    implementation(libs.fragment)
    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.okhttp.mock)
    testImplementation(libs.okhttp.tls)
}
