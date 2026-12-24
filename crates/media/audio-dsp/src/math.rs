//! The functions of sound whose last bits differ between platforms' own math libraries, from one
//! implementation: what is rendered with these is the same to the bit natively and in WebAssembly.
//! (`+ − × ÷`, `sqrt` and rounding are exact everywhere and need no care.)

/// e to the `x`.
#[inline]
pub fn exp(x: f32) -> f32 {
    libm::expf(x)
}
/// 2 to the `x`.
#[inline]
pub fn exp2(x: f32) -> f32 {
    libm::exp2f(x)
}
/// `x` to the `y`.
#[inline]
pub fn pow(x: f32, y: f32) -> f32 {
    libm::powf(x, y)
}
#[inline]
pub fn ln(x: f32) -> f32 {
    libm::logf(x)
}
#[inline]
pub fn log2(x: f32) -> f32 {
    libm::log2f(x)
}
#[inline]
pub fn log10(x: f32) -> f32 {
    libm::log10f(x)
}
#[inline]
pub fn sin(x: f32) -> f32 {
    libm::sinf(x)
}
#[inline]
pub fn cos(x: f32) -> f32 {
    libm::cosf(x)
}
#[inline]
pub fn tan(x: f32) -> f32 {
    libm::tanf(x)
}
#[inline]
pub fn tanh(x: f32) -> f32 {
    libm::tanhf(x)
}

/// The same in double precision, for coefficients and filters that need it.
pub mod double {
    #[inline]
    pub fn exp(x: f64) -> f64 {
        libm::exp(x)
    }
    /// `x` to the `y`.
    #[inline]
    pub fn pow(x: f64, y: f64) -> f64 {
        libm::pow(x, y)
    }
    #[inline]
    pub fn log10(x: f64) -> f64 {
        libm::log10(x)
    }
    #[inline]
    pub fn sin(x: f64) -> f64 {
        libm::sin(x)
    }
    #[inline]
    pub fn cos(x: f64) -> f64 {
        libm::cos(x)
    }
    /// Sine and cosine.
    #[inline]
    pub fn sin_cos(x: f64) -> (f64, f64) {
        libm::sincos(x)
    }
    #[inline]
    pub fn tan(x: f64) -> f64 {
        libm::tan(x)
    }
    #[inline]
    pub fn sinh(x: f64) -> f64 {
        libm::sinh(x)
    }
}

/// Decibels as a gain.
#[inline]
pub fn db_to_gain(db: f32) -> f32 {
    pow(10.0, db / 20.0)
}

/// The frequency in hertz of `pitch`, a semitone a unit, 69 being the A at 440 Hz.
#[inline]
pub fn pitch_to_hertz(pitch: f32) -> f32 {
    440.0 * exp2((pitch - 69.0) / 12.0)
}
