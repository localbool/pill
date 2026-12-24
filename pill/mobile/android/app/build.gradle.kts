// Kotlin: AGP 9 compiles Kotlin itself (built-in Kotlin, on by default, with its bundled Kotlin Gradle plugin), so
// 'org.jetbrains.kotlin.android' is not applied; applying it alongside AGP 9 is a build error.
plugins {
    id("com.android.application")
    // The Glance widgets are Compose (Wave N7b).
    id("org.jetbrains.kotlin.plugin.compose")
}

/** A shared value from variables.gradle (rootProject.ext). */
fun shared(name: String): Any = rootProject.extra[name]!!
fun libVersion(name: String): String = shared(name) as String

// Release signing reads environment variables only; no keystore or password is ever committed.
val releaseKeystore: String? = System.getenv("PILL_ANDROID_KEYSTORE")?.takeIf { it.isNotBlank() }

// A store build's version, from the environment: each Play upload needs a higher code. Unset or empty keeps the default.
val appVersionCode: Int = System.getenv("PILL_ANDROID_VERSION_CODE")?.takeIf { it.isNotEmpty() }?.let {
    // 2100000000 is the highest code Google Play takes.
    it.toIntOrNull()?.takeIf { code -> code in 1..2_100_000_000 }
        ?: throw GradleException("PILL_ANDROID_VERSION_CODE must be a whole number from 1 to 2100000000, not \"$it\"")
} ?: 1
val appVersionName: String = System.getenv("PILL_ANDROID_VERSION_NAME")?.takeIf { it.isNotEmpty() }?.let {
    // One to three numbers, then semver's optional pre-release and build parts.
    it.trim().takeIf { name -> Regex("""[0-9]+(\.[0-9]+){0,2}(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?""").matches(name) }
        ?: throw GradleException("PILL_ANDROID_VERSION_NAME must be a version, as 1.2.0 or 1.2.0-beta.1, not \"$it\"")
} ?: "1.0"

android {
    namespace = "dev.pill.app"
    compileSdk = shared("compileSdkVersion") as Int
    defaultConfig {
        applicationId = "dev.pill.app"
        minSdk = shared("minSdkVersion") as Int
        // Set explicitly: AGP 9 otherwise defaults targetSdk to compileSdk (37).
        targetSdk = shared("targetSdkVersion") as Int
        versionCode = appVersionCode
        versionName = appVersionName
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures {
        // `BuildConfig.DEBUG`: the share sheet's visual preview (MainActivity, ShareTargetActivity) exists only in debug.
        buildConfig = true
    }
    androidResources {
        // Files and dirs to omit from the packaged assets dir, modified to accommodate modern web apps.
        // Default: https://android.googlesource.com/platform/frameworks/base/+/282e181b58cf72b6ca770dc7ca5f91f135444502/tools/aapt/AaptAssets.cpp#61
        ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:.*:!CVS:!thumbs.db:!picasa.ini:!*~"
    }
    buildFeatures {
        compose = true
        // BuildConfig.DEBUG gates the widget gallery (`pill://debug-widgets-preview`).
        buildConfig = true
    }
    compileOptions {
        // Kotlin's jvmTarget follows targetCompatibility under built-in Kotlin.
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
    // JVM tests live in src/test/kotlin; main code stays in src/main/java, which Kotlin compiles too.
    sourceSets.getByName("test").kotlin.directories.add("src/test/kotlin")
    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storePassword = System.getenv("PILL_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PILL_ANDROID_KEYSTORE_ALIAS")
                keyPassword = System.getenv("PILL_ANDROID_KEYSTORE_KEY_PASSWORD") ?: System.getenv("PILL_ANDROID_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (releaseKeystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }
}

dependencies {
    implementation(fileTree(mapOf("dir" to "libs", "include" to listOf("*.jar"))))
    implementation("androidx.appcompat:appcompat:${libVersion("androidxAppCompatVersion")}")
    implementation("androidx.coordinatorlayout:coordinatorlayout:${libVersion("androidxCoordinatorLayoutVersion")}")
    implementation("androidx.core:core-splashscreen:${libVersion("coreSplashScreenVersion")}")
    implementation("androidx.core:core:${libVersion("androidxCoreVersion")}")
    implementation("androidx.activity:activity:${libVersion("androidxActivityVersion")}")
    implementation("androidx.fragment:fragment:${libVersion("androidxFragmentVersion")}")
    implementation(project(":capacitor-android"))

    // Push: FCM only (no Analytics). It stays dormant until the user registers for push.
    implementation(platform("com.google.firebase:firebase-bom:${libVersion("firebaseBomVersion")}"))
    implementation("com.google.firebase:firebase-messaging")
    // X25519 for pill.push.v1; the rest is javax.crypto.
    implementation("com.google.crypto.tink:tink-android:${libVersion("tinkAndroidVersion")}")
    implementation("androidx.biometric:biometric:${libVersion("androidxBiometricVersion")}")
    // QR scanning: CameraX for frames, ZXing to decode them on the device (no ML Kit, no Play services model).
    implementation("androidx.camera:camera-camera2:${libVersion("cameraxVersion")}")
    implementation("androidx.camera:camera-lifecycle:${libVersion("cameraxVersion")}")
    implementation("androidx.camera:camera-view:${libVersion("cameraxVersion")}")
    implementation("com.google.zxing:core:${libVersion("zxingCoreVersion")}")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:${libVersion("kotlinxCoroutinesVersion")}")
    // Background sync: one periodic wake to catch up in the back (SyncWorker). Pinned exactly, as the rest.
    implementation("androidx.work:work-runtime-ktx:2.10.1")
    // Home screen widgets (Wave N7b): Glance (Pill's Dark and Light only, so no Material 3 palette library).
    implementation("androidx.glance:glance-appwidget:${libVersion("glanceVersion")}")

    testImplementation("junit:junit:${libVersion("junitVersion")}")
    // The real org.json (android.jar only has stubs): the tests read the vectors file with it.
    testImplementation("org.json:json:${libVersion("orgJsonVersion")}")
    androidTestImplementation("androidx.test.ext:junit:${libVersion("androidxJunitVersion")}")
    androidTestImplementation("androidx.test.espresso:espresso-core:${libVersion("androidxEspressoCoreVersion")}")
}

// Written by `npx cap sync` (Groovy): Java 21 and any Capacitor plugin projects.
apply(from = "capacitor.build.gradle")

// FCM needs google-services.json, which is never committed; without it the app builds and push stays off.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}
