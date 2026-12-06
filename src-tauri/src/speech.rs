// Audio activity & phantom transcript filtering adapted from sucaline/clide_stt for music.
// Unlike quiet-room mic dictation, music has continuous loud beats — so we only gate out true
// silence/near-silence rather than comparing against the 20th-percentile floor.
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
];

pub fn is_phantom_transcript(text: &str, speech: Duration) -> bool {
    if speech > Duration::from_millis(2500) {
        return false;
    }
    let normalised: String = text
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    normalised.is_empty() || PHANTOM_TRANSCRIPTS.contains(&normalised.as_str())
}
