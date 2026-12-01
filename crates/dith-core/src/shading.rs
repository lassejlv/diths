//! Tone curves shared by the lit procedural sources (`sphere` and `inflate`).

/// Soft highlight roll-off: values above the knee compress smoothly towards 1.0 instead of
/// clipping, so bright highlights keep tonal detail rather than becoming a flat patch.
pub(crate) fn highlight_shoulder(v: f32) -> f32 {
    const KNEE: f32 = 0.78;
    if v <= KNEE {
        return v.max(0.0);
    }
    let headroom = 1.0 - KNEE;
    (KNEE + headroom * (1.0 - (-(v - KNEE) / headroom).exp())).min(1.0)
}
