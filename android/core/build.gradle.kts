plugins {
    alias(libs.plugins.kotlin.jvm)
}

// Pure Kotlin/JVM: ports of packages/core (D-026). No Android dependency, so tests run on the JVM.
kotlin {
    jvmToolchain(17)
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testImplementation(kotlin("test"))
    testRuntimeOnly(libs.junit.platform.launcher)
}

tasks.test {
    useJUnitPlatform()
}
