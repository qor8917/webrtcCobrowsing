import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "app.cobrowse.cobrowse_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "app.cobrowse.cobrowse_app"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName

        // Firebase wakes the app when someone calls (RingMessages.kt). Its file stays out of git; without it the app rings only while it is open.
        val firebase = rootProject.file("../../data/google-services.json")
        if (firebase.exists()) {
            val all = JsonSlurper().parse(firebase) as Map<*, *>
            val project = all["project_info"] as Map<*, *>
            val client = (all["client"] as List<*>).map { it as Map<*, *> }.first {
                ((it["client_info"] as Map<*, *>)["android_client_info"] as Map<*, *>)["package_name"] == applicationId
            }
            resValue("string", "project_id", project["project_id"] as String)
            resValue("string", "gcm_defaultSenderId", project["project_number"] as String)
            resValue("string", "google_app_id", (client["client_info"] as Map<*, *>)["mobilesdk_app_id"] as String)
            resValue("string", "google_api_key", ((client["api_key"] as List<*>).first() as Map<*, *>)["current_key"] as String)
        } else {
            logger.warn("no data/google-services.json: the app will not ring while it is closed")
        }
    }

    buildFeatures {
        resValues = true
    }

    // Android Lint itself crashes on a plugin's sources (NoSuchMethodError in its JavaDocParser), 2026-12. `flutter analyze` checks our code.
    lint {
        checkReleaseBuilds = false
    }

    // Our own key, outside of git (android/key.properties says where). Phones take an update only when it is signed with the same one.
    val key = rootProject.file("key.properties").takeIf { it.exists() }?.let { f -> Properties().apply { f.inputStream().use(::load) } }
    if (key != null) signingConfigs.create("own") {
        storeFile = file(key.getProperty("storeFile"))
        storePassword = key.getProperty("storePassword")
        keyAlias = key.getProperty("keyAlias")
        keyPassword = key.getProperty("storePassword")
    } else logger.warn("no key.properties: signed with this PC's debug key, not an update for phones that have the app")

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName(if (key != null) "own" else "debug")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    compileOnly("io.github.webrtc-sdk:android:150.7871.10") // flutter_webrtc brings it along; here only its types (FreshFrames.kt)
    implementation("com.google.firebase:firebase-messaging:26.0.3")
}
