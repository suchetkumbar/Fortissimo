export { SECURITY_HEADERS } from './http/security-headers.ts';
export { clamp } from './math/clamp.ts';
export { createRng, type Rng } from './rng/rng.ts';
export {
  mean,
  median,
  medianAbsoluteDeviation,
  quantile,
  rms,
  stddev,
  summarize,
  type Summary,
} from './stats/stats.ts';
export {
  decodeWav,
  encodeWav,
  type DecodedWav,
  type PcmAudio,
  type WavEncodeFormat,
  type WavFormat,
} from './audio/wav.ts';
export {
  chirp,
  clickStartIndices,
  clickTrack,
  logSweep,
  logSweepFrequencyHz,
  type ChirpParams,
  type ClickTrackParams,
  type LogSweepParams,
} from './dsp/signals.ts';
export { tukeyWindow } from './dsp/windows.ts';
export {
  applyMap,
  audioSec,
  composeMaps,
  identityMap,
  invertMap,
  linearMap,
  msToSec,
  perfMs,
  secToMs,
  serverMs,
  type AudioSec,
  type ClockValue,
  type LinearMap,
  type PerfMs,
  type ServerMs,
} from './time/time.ts';
export { ntpSample, symmetricSample, type NtpSample } from './clock/ntp.ts';
export {
  ClockSyncEstimator,
  DEFAULT_CLOCK_SYNC_OPTIONS,
  type ClockEstimate,
  type DriftSource,
  type ClockSyncOptions,
} from './clock/estimator.ts';
export {
  DEFAULT_PING_OPTIONS,
  PingScheduler,
  type PingSchedulerOptions,
} from './clock/ping-scheduler.ts';
export {
  MAX_FRAME_CHARS,
  PROTOCOL_VERSION,
  audioStateSchema,
  capabilitiesSchema,
  clientMessageSchema,
  deviceHealthSchema,
  deviceParamsSchema,
  errorCodeSchema,
  parseClientMessage,
  parseServerMessage,
  presentSourceSchema,
  roleSchema,
  roomSnapshotSchema,
  serverMessageSchema,
  timelineEpochSchema,
  type Capabilities,
  type ClientMessage,
  type DeviceHealth,
  type DeviceParamsView,
  type ErrorCode,
  type HostAction,
  type ParseResult,
  type RoomSnapshot,
  type ServerMessage,
  type TimelineEpoch,
} from './protocol/protocol.ts';
export { lowerEnvelopeSlope, type EnvelopePoint } from './clock/envelope.ts';
export {
  CLIENT_EXAMPLES,
  DEVICE_EXAMPLE,
  INVALID_SERVER_FRAMES,
  ROOM_EXAMPLE,
  ROOM_TOKEN_EXAMPLE,
  SERVER_EXAMPLES,
  TRACK_EXAMPLE,
} from './protocol/examples.ts';
export {
  alignByCorrelation,
  crossCorrelate,
  fft,
  nextPow2,
  parabolicPeakOffset,
  type AlignmentResult,
} from './dsp/fft.ts';
export {
  checkDecodeAlignment,
  DEFAULT_ALIGNMENT_SEARCH_SEC,
  MIN_ALIGNMENT_CONFIDENCE,
  type DecodeAlignment,
  type DecodeAlignmentInput,
} from './dsp/decode-alignment.ts';
export {
  advanceAtTrackEnd,
  applyTransport,
  DEFAULT_LEAD_MS,
  endServerMs,
  leadPolicyMs,
  MAX_LEAD_MS,
  positionAt,
  type PausedEpoch,
  type PlayingEpoch,
  type QueueTrack,
  type TransportAction,
  type TransportContext,
  type TransportResult,
} from './playback/timeline.ts';
export {
  correctionStep,
  DEFAULT_CORRECTION,
  INITIAL_CORRECTION,
  type CorrectionConfig,
  type CorrectionDecision,
  type CorrectionState,
  type CorrectionStep,
} from './playback/correction.ts';
export {
  DEFAULT_PRESENTATION,
  PresentationMapEstimator,
  presentAt,
  type PresentationOptions,
  type PresentationSample,
} from './playback/presentation.ts';
export {
  audioSecForServerMs,
  heardAtServerMs,
  planStart,
  positionErrorSec,
  type PlaybackMaps,
  type StartPlan,
} from './playback/schedule.ts';
export {
  DEFAULT_RECONNECT,
  isTerminalClose,
  reconnectDelayMs,
  STALE_CONNECTION_MS,
  type ReconnectConfig,
} from './net/reconnect.ts';
export {
  analyzeClickRecording,
  type ClickAnalysis,
  type ClickAnalysisOptions,
  type ClickBeat,
  type ClickMinute,
} from './dsp/click-analysis.ts';
