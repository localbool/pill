// Top-level build file. AGP and the Google Services plugin come from the buildscript classpath, as in Capacitor's
// own template, so the generated Groovy scripts and the Capacitor library resolve them the same way.
buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.4.1")
        classpath("com.google.gms:google-services:4.5.0")
        // Compose's compiler for the Glance widgets: the version of the Kotlin AGP 9.4.1 builds with (2.2.10).
        classpath("org.jetbrains.kotlin:compose-compiler-gradle-plugin:2.2.10")
    }
}

// SDK levels and shared versions live on rootProject.ext, where Capacitor's library reads them.
apply(from = "variables.gradle")

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
