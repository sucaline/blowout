// Speech activity & phantom transcript filtering ported from sucaline/clide_stt.
// Prevents Whisper from hallucinating "Thank you." / "Thanks for watching." on silent/instrumental spans.
use std::time::Duration;

const SAMPLE_RATE: usize = 16_000;
const FRAME_SAMPLES: usize = SAMPLE_RATE / 50; // 20 ms
const FLOOR_MULTIPLE: f32 = 3.0;
const ABSOLUTE_MINIMUM: f32 = 0.0015;
pub const MIN_SPEECH: Duration = Duration::from_millis(250);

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
    let levels: Vec<f32> = samples.chunks(FRAME_SAMPLES).map(frame_level).collect();
    if levels.is_empty() {
        return SpeechStats {
            speech: Duration::ZERO,
        };
    }

    let mut sorted = levels.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let floor = sorted[sorted.len() / 5];
    let threshold = (floor * FLOOR_MULTIPLE).max(ABSOLUTE_MINIMUM);

    let voiced = levels.iter().filter(|level| **level > threshold).count();
    SpeechStats {
        speech: Duration::from_millis(voiced as u64 * 20),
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
    "bye",
    "bye bye",
    "goodbye",
    "you",
    "so",
    "okay",
    "oh",
    "uh",
    "um",
    "hmm",
    "subtitles by the amara org community",
    "transcribed by",
];

pub fn is_phantom_transcript(text: &str, speech: Duration) -> bool {
    if speech > Duration::from_millis(1500) {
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
