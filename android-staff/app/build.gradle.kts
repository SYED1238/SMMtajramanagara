import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keystoreProps = Properties()
val keystorePropsFile = rootProject.file("keystore.properties")
if (keystorePropsFile.exists()) {
    keystorePropsFile.inputStream().use { keystoreProps.load(it) }
}

fun resolveSigning(prefix: String): Quad? {
    val envPrefix = prefix.uppercase()
    val rawPath = (
        System.getenv("ANDROID_${envPrefix}_KEYSTORE_FILE")
            ?: System.getenv("ANDROID_KEYSTORE_FILE")
            ?: keystoreProps.getProperty("${prefix}StoreFile")
            ?: keystoreProps.getProperty("storeFile")
            ?: ""
        ).trim()
    val storePass = (
        System.getenv("ANDROID_${envPrefix}_KEYSTORE_PASSWORD")
            ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
            ?: keystoreProps.getProperty("${prefix}StorePassword")
            ?: keystoreProps.getProperty("storePassword")
            ?: ""
        ).trim()
    val alias = (
        System.getenv("ANDROID_${envPrefix}_KEY_ALIAS")
            ?: System.getenv("ANDROID_KEY_ALIAS")
            ?: keystoreProps.getProperty("${prefix}KeyAlias")
            ?: keystoreProps.getProperty("keyAlias")
            ?: ""
        ).trim()
    val keyPass = (
        System.getenv("ANDROID_${envPrefix}_KEY_PASSWORD")
            ?: System.getenv("ANDROID_KEY_PASSWORD")
            ?: keystoreProps.getProperty("${prefix}KeyPassword")
            ?: keystoreProps.getProperty("keyPassword")
            ?: storePass
        ).trim()

    if (rawPath.isEmpty() || storePass.isEmpty() || alias.isEmpty()) return null
    val resolvedFile = rootProject.file(rawPath)
    if (!resolvedFile.exists()) return null
    return Quad(resolvedFile, storePass, alias, keyPass.ifEmpty { storePass })
}

data class Quad(
    val storeFile: java.io.File,
    val storePassword: String,
    val keyAlias: String,
    val keyPassword: String
)

val waiterSigning = resolveSigning("waiter")
val kitchenInSigning = resolveSigning("kitchenIn")

android {
    namespace = "in.foodbliz.smm.staff"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        create("waiterRelease") {
            if (waiterSigning != null) {
                storeFile = waiterSigning.storeFile
                storePassword = waiterSigning.storePassword
                keyAlias = waiterSigning.keyAlias
                keyPassword = waiterSigning.keyPassword
            }
        }
        create("kitchenInRelease") {
            if (kitchenInSigning != null) {
                storeFile = kitchenInSigning.storeFile
                storePassword = kitchenInSigning.storePassword
                keyAlias = kitchenInSigning.keyAlias
                keyPassword = kitchenInSigning.keyPassword
            }
        }
    }

    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("debug")
        }
        getByName("release") {
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    flavorDimensions += "staffApp"
    productFlavors {
        create("waiter") {
            dimension = "staffApp"
            applicationId = "in.foodbliz.smm.waiter"
            signingConfig = if (waiterSigning != null) {
                signingConfigs.getByName("waiterRelease")
            } else {
                signingConfigs.getByName("debug")
            }
            buildConfigField("String", "APP_ROLE", "\"waiter\"")
            buildConfigField("String", "DEFAULT_BASE_URL", "\"https://smmtaj-ramanagara.foodbliz.in\"")
            buildConfigField("String", "PORTAL_PATH", "\"/waiter\"")
            buildConfigField("boolean", "KEEP_SCREEN_ON_ALWAYS", "false")
            resValue("string", "app_name", "SMM Waiter")
            resValue("string", "portal_url", "https://smmtaj-ramanagara.foodbliz.in/waiter")
            manifestPlaceholders["launchPathPrefix"] = "/waiter"
        }
        create("kitchenIn") {
            dimension = "staffApp"
            applicationId = "in.foodbliz.smm.kitchen"
            signingConfig = if (kitchenInSigning != null) {
                signingConfigs.getByName("kitchenInRelease")
            } else {
                signingConfigs.getByName("debug")
            }
            buildConfigField("String", "APP_ROLE", "\"kitchen-in\"")
            buildConfigField("String", "DEFAULT_BASE_URL", "\"https://smmtaj-ramanagara.foodbliz.in\"")
            buildConfigField("String", "PORTAL_PATH", "\"/kitchen-in\"")
            buildConfigField("boolean", "KEEP_SCREEN_ON_ALWAYS", "true")
            resValue("string", "app_name", "SMM Kitchen-In")
            resValue("string", "portal_url", "https://smmtaj-ramanagara.foodbliz.in/kitchen-in")
            manifestPlaceholders["launchPathPrefix"] = "/kitchen-in"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += setOf("/META-INF/{AL2.0,LGPL2.1}")
        }
    }
}

configurations.all {
    resolutionStrategy {
        force("androidx.fragment:fragment:1.8.7")
        force("androidx.fragment:fragment-ktx:1.8.7")
    }
}

dependencies {
    constraints {
        implementation("androidx.fragment:fragment:1.8.7") {
            because("2026 Play Store SDK compliance: prevent transitive pull of androidx.fragment:1.0.0")
        }
    }

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.fragment:fragment:1.8.7")
    implementation("androidx.fragment:fragment-ktx:1.8.7")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("com.google.android.material:material:1.12.0")
}
