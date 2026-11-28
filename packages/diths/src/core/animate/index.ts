/** dith animate in the TS core: options, frame sources, temporal dithering, APNG/GIF encoding and the command. */

export { animateFrames, animateReportToJson, defaultDelayMs, dryRunAnimate, encodeAnimation, finishAnimate, frameFiles, gifTimingNote, parseByteSize, parseFrameTime, parseTimings, renderAnimate, resolveAnimate, resolveAnimateSource, uniformFps, type AnimateCommandOptions, type AnimateFile, type AnimateFrames, type AnimateHost, type AnimatePlan, type AnimateReport, type AnimateResult, type AnimateSource, type FrameEntry, type FrameTime } from "./command.ts";
export { encodeGif, GifCanvas, gifDelayCentis, type GifRegion } from "./encode-gif.ts";
export { applyHolds, applyPingPong, composeSpritesheet, convertImageFrames, decodeAnimatedFrames, decodeContainerFrames, fpsDelayMs, generateProceduralFrames, type DecodedFrame } from "./frames.ts";
export { NeuQuant, neuquantQuantizer } from "./neuquant.ts";
export { ANIM_FORMATS, applyEasing, defaultAnimDitherOptions, EASINGS, inferAnimFormat, parseFloatRange, parseScreenDrift, parseU32Range, sampleFloat, sampleU32, SWEEP_MODES, sweepShape, TEMPORAL_MODES, type AnimatedOutput, type AnimDitherOptions, type AnimFormat, type Easing, type FloatRange, type ProceduralMotion, type ScreenDrift, type SweepMode, type TemporalMode, type U32Range } from "./options.ts";
export { applyPaletteCycle, ditherAnimationFrames, frameSweepT, sourceChangeMask, type AnimOverlays } from "./temporal.ts";
