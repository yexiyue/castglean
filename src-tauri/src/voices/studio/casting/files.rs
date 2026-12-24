//! Synchronous capture, playback and adoption of approved audition audio.
use super::*;
use std::io;
pub(super) fn capture(
    state: &StudioState,
    job: &StudioJob,
    path: &Path,
) -> Result<Option<crate::voices::LibraryVoice>, String> {
    let store = state.store.lock().map_err(|_| "studio unavailable")?;
    let audio = job
        .audio
        .as_ref()
        .and_then(|id| store.media.get(id))
        .ok_or("audio missing")?;
    let mut reader = audio.file.reopen().map_err(|error| error.to_string())?;
    let candidate = job
        .candidate
        .as_deref()
        .map(|id| store.reference(id))
        .transpose()?;
    drop(store);
    let parent = path.parent().ok_or("audio directory missing")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    io::copy(&mut reader, &mut file)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|error| error.to_string())?;
    file.persist_noclobber(path)
        .map_err(|error| error.to_string())?;
    Ok(candidate.map(|candidate| candidate.asset().into()))
}

pub(crate) fn load_audio(app: &tauri::AppHandle, path: &Path) -> Result<String, String> {
    let bytes = read_audio(path)?;
    register_audio(app, &bytes)
}

pub(super) fn comparison_samples(path: &Path) -> Result<(hound::WavSpec, Vec<i16>), String> {
    let original = read_audio(path)?;
    let mut reader = hound::WavReader::new(io::Cursor::new(original)).map_err(|e| e.to_string())?;
    let spec = reader.spec();
    let samples: Vec<i16> = reader
        .samples()
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    if samples.is_empty() || spec.sample_rate == 0 {
        return Err("empty comparison audio".into());
    }
    Ok((spec, samples))
}

pub(crate) fn load_normalized_audio(app: &tauri::AppHandle, path: &Path) -> Result<String, String> {
    let modified = std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(|error| error.to_string())?;
    let (spec, samples) = comparison_samples(path)?;
    let peak = samples
        .iter()
        .map(|&sample| f64::from(sample).abs())
        .fold(0.0, f64::max);
    let energy: f64 = samples
        .iter()
        .map(|&sample| f64::from(sample).powi(2))
        .sum();
    let rms = (energy / samples.len().max(1) as f64).sqrt();
    // Equalize the average level while keeping transients below full scale.
    let gain = (3_200.0 / rms.max(1.0))
        .min(29_000.0 / peak.max(1.0))
        .min(4.0);
    let mut output = io::Cursor::new(Vec::new());
    let mut writer = hound::WavWriter::new(&mut output, spec).map_err(|e| e.to_string())?;
    for sample in samples {
        writer
            .write_sample((f64::from(sample) * gain).round() as i16)
            .map_err(|e| e.to_string())?;
    }
    writer.finalize().map_err(|e| e.to_string())?;
    let state = app.state::<StudioState>();
    let mut store = state.store.lock().map_err(|_| "studio unavailable")?;
    let id = store.audio(output.get_ref(), None)?;
    let media = store.media.get_mut(&id).ok_or("audio missing")?;
    media.retained = false;
    media.normalized_source = Some((path.to_owned(), modified));
    Ok(id)
}

pub(crate) fn active_normalized_audio(app: &tauri::AppHandle, id: &str, path: &Path) -> bool {
    let Ok(modified) = std::fs::metadata(path).and_then(|metadata| metadata.modified()) else {
        return false;
    };
    app.state::<StudioState>().store.lock().is_ok_and(|store| {
        store.media.get(id).is_some_and(|media| {
            !media.leases.is_empty()
                && media
                    .normalized_source
                    .as_ref()
                    .is_some_and(|(source, timestamp)| source == path && *timestamp == modified)
        })
    })
}

fn register_audio(app: &tauri::AppHandle, bytes: &[u8]) -> Result<String, String> {
    app.state::<StudioState>()
        .store
        .lock()
        .map_err(|_| "studio unavailable")?
        .audio(bytes, None)
}

fn read_audio(path: &Path) -> Result<Vec<u8>, String> {
    crate::voices::studio::reference::read_audio_as_wav(path, "casting audio exceeds size limit")
}

pub(crate) fn save(
    app: &tauri::AppHandle,
    path: &Path,
    metadata: &crate::voices::LibraryVoice,
) -> Result<(), String> {
    save_with_library(
        &app.state::<crate::voices::VoiceState>().library,
        path,
        metadata,
    )
}

fn save_with_library(
    library: &talechime::VoiceLibrary,
    path: &Path,
    metadata: &crate::voices::LibraryVoice,
) -> Result<(), String> {
    let engine = match &metadata.origin {
        crate::voices::VoiceOrigin::Designed { engine } => engine.clone(),
        _ => return Err("missing design engine".into()),
    };
    let source = talechime::VoiceSource::Designed(engine);
    if let Ok((existing, wav)) = library.load(&metadata.id) {
        if existing.transcript() == metadata.transcript
            && existing.description() == metadata.description.as_deref()
            && existing.source() == &source
            && existing.wav_bytes() as f64 == metadata.bytes
            && (!path.exists() || read_audio(path)? == wav)
        {
            return Ok(());
        }
        return Err("casting candidate identity conflicts with saved voice".into());
    }
    let bytes = read_audio(path)?;
    let candidate = talechime::VoiceCandidate::new(
        &metadata.id,
        &metadata.name,
        bytes,
        &metadata.transcript,
        metadata.description.as_deref(),
        source,
    )
    .map_err(|error| error.to_string())?;
    library
        .save_candidate(&candidate)
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
#[test]
fn resumed_save_reuses_the_listened_reference() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("preview.wav");
    let mut writer = hound::WavWriter::create(
        &path,
        hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for index in 0..24000 {
        writer.write_sample((index % 16 * 90) as i16).unwrap();
    }
    writer.finalize().unwrap();
    let wav = std::fs::read(&path).unwrap();
    let candidate = talechime::VoiceCandidate::new(
        "casting-design",
        "Casting design",
        wav.clone(),
        "Preview text",
        Some("Warm speaking voice"),
        talechime::VoiceSource::Designed("engine".into()),
    )
    .unwrap();
    let metadata = candidate.asset().into();
    let library_path = root.path().join("library");
    let library = talechime::VoiceLibrary::open(&library_path).unwrap();
    save_with_library(&library, &path, &metadata).unwrap();
    drop(library);
    let reopened = talechime::VoiceLibrary::open(library_path).unwrap();
    std::fs::remove_file(&path).unwrap();
    save_with_library(&reopened, &path, &metadata).unwrap();
    assert_eq!(reopened.read_wav("casting-design").unwrap(), wav);
    assert_eq!(reopened.inventory().unwrap().assets.len(), 1);
}
