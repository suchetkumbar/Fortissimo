pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

plugins {
    // Provisions the JDKs that toolchains ask for (JDK 21 for Robolectric tests), on dev machines and CI alike.
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "fortissimo"

// core: pure Kotlin/JVM ports of packages/core (D-026). app: the Android app (Compose).
// engine: the C++ audio engine on Oboe behind a JNI facade.
include(":core", ":engine", ":app")
