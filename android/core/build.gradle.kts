plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

// Pure Kotlin/JVM: ports of packages/core (D-026). No Android dependency, so tests run on the JVM.
kotlin {
    jvmToolchain(17)
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    implementation(libs.kotlinx.serialization.json)
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testImplementation(kotlin("test"))
    testRuntimeOnly(libs.junit.platform.launcher)
}

tasks.test {
    useJUnitPlatform()
    // Golden vectors from the TS core (fixtures/vectors, D-026); read by the *VectorsTest classes.
    val vectors = rootDir.resolve("../fixtures/vectors")
    inputs.dir(vectors)
    systemProperty("fortissimo.vectors", vectors.absolutePath)
}
