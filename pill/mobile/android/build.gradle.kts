// Top-level build file. AGP and the Google Services plugin come from the buildscript classpath, as in Capacitor's
// own template, so the generated Groovy scripts and the Capacitor library resolve them the same way.
buildscript {
    // The Google Services plugin serves the play flavor alone, and only a build that has a google-services.json (never
    // committed): without one, or when a foss task is asked for, it is not even resolved. One build cannot do both.
    val tasks = gradle.startParameter.taskNames
    val foss = tasks.any { it.contains("foss", ignoreCase = true) }
    val hasConfig = file("app/google-services.json").exists()
    val googleServices by project.extra(hasConfig && !foss)
    if (hasConfig && foss) {
        val refusal = "app/google-services.json is set: build the play and foss flavors in separate runs, or play would ship without push"
        if (tasks.any { it.contains("play", ignoreCase = true) }) throw GradleException(refusal)
        // `assembleRelease` and `bundleRelease` build play without naming it: what is about to run says so. Only what makes
        // an APK or a bundle counts, not `bundlePlayReleaseClassesToRuntimeJar` and the like, which the JVM tests need.
        val shipsPlay = Regex("(package|assemble|bundle)Play(Debug|Release)(Bundle|UniversalApk)?")
        gradle.taskGraph.whenReady { if (allTasks.any { shipsPlay.matches(it.name) }) throw GradleException(refusal) }
    }
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.4.1")
        if (googleServices) classpath("com.google.gms:google-services:4.5.0")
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
