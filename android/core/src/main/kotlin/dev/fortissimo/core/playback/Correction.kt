package dev.fortissimo.core.playback

import dev.fortissimo.core.math.clamp
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sign

// Port of packages/core/src/playback/correction.ts (golden vectors: correction.json).

data class CorrectionConfig(
    val maxTrim: Double = 5e-4,
    val kpPerSec: Double = 0.1,
    val kiPerSec2: Double = 0.002,
    val slewPerSec: Double = 2e-4,
    val deadbandSec: Double = 0.0005,
    val reseekAboveSec: Double = 0.02,
    val reseekHoldSec: Double = 2.0,
)

data class CorrectionState(
    val rate: Double = 1.0,
    val integralSec2: Double = 0.0,
    val lastReseekSec: Double? = null,
    val lastStepSec: Double? = null,
)

sealed interface CorrectionDecision {
    val rate: Double

    data class Rate(
        override val rate: Double,
    ) : CorrectionDecision

    data class Reseek(
        val byPositionSec: Double,
        override val rate: Double,
    ) : CorrectionDecision
}

data class CorrectionStep(
    val state: CorrectionState,
    val decision: CorrectionDecision,
)

fun correctionStep(
    state: CorrectionState,
    errorSec: Double,
    nowSec: Double,
    config: CorrectionConfig = CorrectionConfig(),
): CorrectionStep {
    if (!errorSec.isFinite()) {
        return CorrectionStep(
            state.copy(lastStepSec = nowSec),
            CorrectionDecision.Rate(state.rate),
        )
    }
    val dtSec = if (state.lastStepSec == null) 0.0 else clamp(nowSec - state.lastStepSec, 0.0, 1.0)

    val sinceReseek = if (state.lastReseekSec == null) Double.POSITIVE_INFINITY else nowSec - state.lastReseekSec
    val threshold = if (sinceReseek < config.reseekHoldSec) 3 * config.reseekAboveSec else config.reseekAboveSec
    if (abs(errorSec) > threshold) {
        val rate = 1 + clamp(-config.kiPerSec2 * state.integralSec2, -config.maxTrim, config.maxTrim)
        return CorrectionStep(
            CorrectionState(rate, state.integralSec2, nowSec, nowSec),
            CorrectionDecision.Reseek(-errorSec, rate),
        )
    }

    val e = sign(errorSec) * max(0.0, abs(errorSec) - config.deadbandSec)
    val proportional = -config.kpPerSec * e
    val integralLimit = config.maxTrim / config.kiPerSec2
    var integral = clamp(state.integralSec2 + e * dtSec, -integralLimit, integralLimit)
    var trim = proportional - config.kiPerSec2 * integral
    if (abs(trim) > config.maxTrim) {
        if (sign(e) == sign(-trim)) integral = state.integralSec2
        trim = clamp(trim, -config.maxTrim, config.maxTrim)
    }
    val maxChange = config.slewPerSec * dtSec
    val rate = clamp(1 + trim, state.rate - maxChange, state.rate + maxChange)
    return CorrectionStep(CorrectionState(rate, integral, state.lastReseekSec, nowSec), CorrectionDecision.Rate(rate))
}
