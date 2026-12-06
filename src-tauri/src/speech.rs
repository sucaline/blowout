// Audio activity & hallucination filtering for music transcription.
// Only gates true silence/near-silence (~ -54 dBFS) and filters common Whisper YouTube/caption
// hallucinations and repetitive token loops across multiple languages.
use std::time::Duration;

const SAMPLE_RATE: usize = 16_000;
const FRAME_SAMPLES: usize = SAMPLE_RATE / 50; // 20 ms
const SILENCE_THRESHOLD: f32 = 0.002; // ~ -54 dBFS
pub const MIN_SPEECH: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpeechStats {
    pub speech: Duration,
}

impl SpeechStats {
    pub fn has_speech(&self) -> bool {
        self.speech >= MIN_SPEECH
    }
}

pub fn analyze(samples: &[i16]) -> SpeechStats {
    if samples.is_empty() {
        return SpeechStats {
            speech: Duration::ZERO,
        };
    }
    let active_frames = samples
        .chunks(FRAME_SAMPLES)
        .filter(|frame| frame_level(frame) > SILENCE_THRESHOLD)
        .count();
    SpeechStats {
        speech: Duration::from_millis(active_frames as u64 * 20),
    }
}

fn frame_level(frame: &[i16]) -> f32 {
    let sum: f64 = frame
        .iter()
        .map(|sample| {
            let value = f64::from(*sample) / 32768.0;
            value * value
        })
        .sum();
    (sum / frame.len().max(1) as f64).sqrt() as f32
}

/// Prepare 16 kHz mono PCM for Whisper singing recognition (never touches playback audio):
/// 1. 2nd-order Butterworth high-pass at 140 Hz removes sub-bass/808/kick-drum rumble that
///    drowns out vocals and triggers Whisper hallucinations while preserving vocal formants.
/// 2. Gentle RMS normalization (capped so silence isn't amplified) keeps quiet/loud tracks in
///    Whisper's optimal level range without clipping.
pub fn preprocess_for_whisper(pcm: &mut [f32]) {
    if pcm.len() < 32 {
        return;
    }
    // 2nd-order Butterworth high-pass filter @ fc = 140 Hz, fs = 16000 Hz
    let fc = 140.0f64;
    let fs = SAMPLE_RATE as f64;
    let k = (std::f64::consts::PI * fc / fs).tan();
    let norm = 1.0 / (1.0 + std::f64::consts::SQRT_2 * k + k * k);
    let b0 = norm;
    let b1 = -2.0 * norm;
    let b2 = norm;
    let a1 = 2.0 * (k * k - 1.0) * norm;
    let a2 = (1.0 - std::f64::consts::SQRT_2 * k + k * k) * norm;

    let (mut z1, mut z2) = (0.0f64, 0.0f64);
    let mut sum_sq = 0.0f64;
    let mut peak = 0.0f32;
    for s in pcm.iter_mut() {
        let x = f64::from(*s);
        let y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        let yf = y as f32;
        *s = yf;
        sum_sq += y * y;
        let a = yf.abs();
        if a > peak {
            peak = a;
        }
    }

    let rms = (sum_sq / pcm.len() as f64).sqrt() as f32;
    if rms > 0.005 && peak > 1e-4 {
        // Target RMS ~0.12 (-18 dBFS), bounded gain [0.35x .. 4.0x], never exceeding 0.95 peak
        let gain = (0.12 / rms).clamp(0.35, 4.0).min(0.95 / peak);
        if (gain - 1.0).abs() > 0.05 {
            for s in pcm.iter_mut() {
                *s = (*s * gain).clamp(-1.0, 1.0);
            }
        }
    }
}

const PHANTOM_TRANSCRIPTS: &[&str] = &[
    "thank you",
    "thank you very much",
    "thank you so much",
    "thanks",
    "thanks for watching",
    "thank you for watching",
    "thank you for watching and i ll see you in the next video",
    "please subscribe",
    "like and subscribe",
    "subtitles by the amara org community",
    "transcribed by",
    "music",
    "applause",
    "laughter",
    "vielen dank fürs zuschauen",
    "vielen dank für s zuschauen",
    "danke fürs zuschauen",
    "untertitel von",
    "untertitel der amara org community",
    "merci d avoir regardé",
    "sous titres",
    "gracias por ver",
    "subtítulos por",
    "mbc 뉴스",
    "시청해주셔서 감사합니다",
    "ご視聴ありがとうございました",
];

fn normalise(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Detect classic Whisper hallucination loops where a single word, 2-word phrase, or character
/// repeats endlessly (e.g. "लिवा लिवा लिवा...", "~~~~~~~~~~", or runaway max-context truncated UTF-8).
pub fn is_repetitive_hallucination(text: &str) -> bool {
    // Runaway 448-token hallucination loops often end in a broken UTF-8 character ('\u{FFFD}')
    if text.contains('\u{FFFD}') {
        return true;
    }
    // Reject repeated non-alphanumeric symbol walls like "(~~~~~~~~~~~~~~~~~~" or ".........."
    let chars: Vec<char> = text.chars().filter(|c| !c.is_whitespace()).collect();
    if chars.len() >= 8 {
        let mut max_char_run = 1usize;
        let mut run = 1usize;
        for i in 1..chars.len() {
            if chars[i] == chars[i - 1] {
                run += 1;
                if run > max_char_run {
                    max_char_run = run;
                }
            } else {
                run = 1;
            }
        }
        if max_char_run >= 6 {
            return true;
        }
        let alnum = chars.iter().filter(|c| c.is_alphanumeric()).count();
        if alnum * 3 < chars.len() {
            return true;
        }
    }

    let norm = normalise(text);
    let words: Vec<&str> = norm.split_whitespace().collect();
    if words.len() < 4 {
        return false;
    }
    // Same word repeated 4+ times in a row (e.g. "you you you you", "लिवा लिवा लिवा लिवा")
    let mut run = 1usize;
    for i in 1..words.len() {
        if words[i] == words[i - 1] {
            run += 1;
            if run >= 4 {
                return true;
            }
        } else {
            run = 1;
        }
    }
    // Same 2-word phrase repeated 4+ times (e.g. "ask me ask me ask me ask me")
    if words.len() >= 8 {
        let mut pair_run = 1usize;
        let mut i = 2;
        while i + 1 < words.len() {
            if words[i] == words[i - 2] && words[i + 1] == words[i - 1] {
                pair_run += 1;
                if pair_run >= 4 {
                    return true;
                }
            } else {
                pair_run = 1;
            }
            i += 2;
        }
    }
    false
}

pub fn is_phantom_transcript(text: &str, speech: Duration) -> bool {
    let norm = normalise(text);
    if norm.is_empty() {
        return true;
    }
    if is_repetitive_hallucination(text) {
        return true;
    }
    // Caption-outro hallucinations are always dropped regardless of clip length
    if norm.contains("amara org")
        || norm.contains("thanks for watching")
        || norm.contains("thank you for watching")
        || norm.contains("vielen dank fürs zuschauen")
        || norm.contains("subscribe")
        || norm.contains("untertitel")
    {
        return true;
    }
    if speech > Duration::from_millis(2500) {
        return false;
    }
    PHANTOM_TRANSCRIPTS.contains(&norm.as_str())
}
