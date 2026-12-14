import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "dev.omnipilot.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.omnipilot.app"
        minSdk = 26
        targetSdk = 35
        versionCode = System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull() ?: 3
        versionName = "1.0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
    val keystorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
    val keyAliasEnv = System.getenv("ANDROID_KEY_ALIAS")
    val keyPasswordEnv = System.getenv("ANDROID_KEY_PASSWORD")

    val hasReleaseKeystore = !keystorePath.isNullOrBlank() &&
        File(keystorePath).exists() &&
        !keystorePassword.isNullOrBlank() &&
        !keyAliasEnv.isNullOrBlank() &&
        !keyPasswordEnv.isNullOrBlank()

    val debugKeystorePath = System.getenv("ANDROID_DEBUG_KEYSTORE_PATH")
    val debugKeystorePassword = System.getenv("ANDROID_DEBUG_KEYSTORE_PASSWORD")
    val debugKeyAliasEnv = System.getenv("ANDROID_DEBUG_KEY_ALIAS")
    val debugKeyPasswordEnv = System.getenv("ANDROID_DEBUG_KEY_PASSWORD")

    val hasCustomDebugKeystore = !debugKeystorePath.isNullOrBlank() &&
        File(debugKeystorePath).exists() &&
        !debugKeystorePassword.isNullOrBlank() &&
        !debugKeyAliasEnv.isNullOrBlank() &&
        !debugKeyPasswordEnv.isNullOrBlank()

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = File(keystorePath!!)
                storePassword = keystorePassword
                keyAlias = keyAliasEnv
                keyPassword = keyPasswordEnv
            }
        }
        if (hasCustomDebugKeystore) {
            create("ciDebug") {
                storeFile = File(debugKeystorePath!!)
                storePassword = debugKeystorePassword
                keyAlias = debugKeyAliasEnv
                keyPassword = debugKeyPasswordEnv
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            isMinifyEnabled = false
            if (hasCustomDebugKeystore) {
                signingConfig = signingConfigs.getByName("ciDebug")
            }
        }
    }

    flavorDimensions += "distribution"
    productFlavors {
        create("github") {
            dimension = "distribution"
            buildConfigField("String", "FLAVOR_NAME", "\"github\"")
            buildConfigField("Boolean", "IS_GITHUB_FLAVOR", "true")
        }
        create("play") {
            dimension = "distribution"
            buildConfigField("String", "FLAVOR_NAME", "\"play\"")
            buildConfigField("Boolean", "IS_GITHUB_FLAVOR", "false")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    lint {
        abortOnError = true
        checkReleaseBuilds = false
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation(platform("androidx.compose:compose-bom:2024.11.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("androidx.documentfile:documentfile:1.0.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
