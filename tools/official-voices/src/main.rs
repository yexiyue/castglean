//! Local JSON bridge to the same transfer implementation used by CastGlean.
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::json;
use std::{fs, io, path::PathBuf};
use talechime_core::voices::{
    ExportTarget, ImportAction, ImportDecision, ImportStatus, TransferControl, VoiceLibrary,
    VoiceSource,
};

#[derive(Deserialize)]
struct Item {
    package: PathBuf,
    asset: String,
    name: String,
    transcript: String,
    description: String,
    engine: Option<String>,
    reference: PathBuf,
}

fn main() -> Result<()> {
    let items: Vec<Item> = serde_json::from_reader(io::stdin())?;
    let directory = tempfile::tempdir()?;
    let library = VoiceLibrary::open(directory.path())?;
    let control = TransferControl::default();
    let paths: Vec<_> = items.iter().map(|i| i.package.clone()).collect();
    match std::env::args().nth(1).as_deref() {
        Some("export") => {
            for item in items {
                let source = item
                    .engine
                    .map_or(VoiceSource::Imported, VoiceSource::Designed);
                library.create(
                    &item.asset,
                    &item.name,
                    &fs::read(item.reference)?,
                    &item.transcript,
                    Some(&item.description),
                    source,
                )?;
                library.export_bundle(
                    &[item.asset.parse()?],
                    &item.package,
                    ExportTarget::CreateNew,
                    Default::default(),
                    &control,
                )?;
            }
        }
        Some("import") => {
            for replay in [false, true] {
                let preview = library.inspect_import(&paths, Default::default(), &control)?;
                ensure!(
                    preview.entries().len() == items.len(),
                    "unexpected asset count"
                );
                for entry in preview.entries() {
                    ensure!(entry.sources.len() == 1, "duplicate asset");
                    let item = &items[entry.sources[0].package_index];
                    let a = &entry.asset;
                    ensure!(
                        a.id() == item.asset
                            && a.name() == item.name
                            && a.transcript() == item.transcript
                            && a.description() == Some(item.description.as_str())
                            && *a.source()
                                == item
                                    .engine
                                    .clone()
                                    .map_or(VoiceSource::Imported, VoiceSource::Designed),
                        "package identity mismatch for {}",
                        item.asset
                    );
                }
                let decisions = (0..items.len())
                    .map(|entry| ImportDecision {
                        entry,
                        action: ImportAction::Import,
                    })
                    .collect();
                let plan = library.plan_import(preview, decisions)?;
                let report = library.import_selected(plan, &control);
                ensure!(report.items.len() == items.len());
                for result in report.items {
                    ensure!(
                        matches!(
                            (replay, result.status),
                            (false, ImportStatus::Imported) | (true, ImportStatus::AlreadyPresent)
                        ),
                        "unexpected import result: {:?}",
                        result.error
                    );
                }
            }
            let mut results = Vec::new();
            for item in items {
                let (asset, wav) = library.load(&item.asset)?;
                fs::write(item.reference, wav)?;
                results.push(
                    json!({"fingerprint":asset.fingerprint(),"assetDigest":asset.asset_digest()}),
                );
            }
            println!("{}", serde_json::to_string(&results)?);
        }
        _ => anyhow::bail!("expected export or import"),
    }
    Ok(())
}
