//! Print raw native predictions for a local evaluation directory.
use castglean_voice_analysis::{Classifier, Kind, analyze};
fn main() -> anyhow::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mut models = Vec::new();
    for kind in [Kind::Gender, Kind::Age] {
        let path = args
            .next()
            .ok_or_else(|| anyhow::anyhow!("expected gender.onnx age.onnx wav..."))?;
        models.push(Classifier::load(kind, path.as_ref())?);
    }
    for file in args {
        let path = std::path::Path::new(&file);
        let a = analyze(&std::fs::read(path)?, &mut models)?;
        if let (Some((g, p)), Some((b, q))) = (a.gender, a.age) {
            println!(
                "{} {} {} {} {g} {p} {b} {q}",
                path.file_stem().unwrap_or_default().to_string_lossy(),
                a.hz,
                a.span,
                a.balance
            );
        }
    }
    Ok(())
}
