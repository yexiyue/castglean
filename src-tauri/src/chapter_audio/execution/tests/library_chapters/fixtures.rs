//! Only synthetic public text and isolated temporary library bundles.
use super::*;
use crate::voice_binding::LibraryRole;
use crate::voice_binding::VoiceGender;
use serde_json::json;
use std::path::PathBuf;
use talechime::{
    ExportTarget, ImportAction, ImportDecision, ImportStatus, TransferControl, VoiceLibrary,
    VoiceSource,
};

pub(super) const FIRST: [&str; 4] = [
    "雨停了，林舟走到渡口。",
    "末班船还没走吧？",
    "还早，离开船还有十分钟。",
    "广播里传来了报时声。",
];
pub(super) const SECOND: [&str; 4] = [
    "第二天清晨，船靠了岸。",
    "你看，岸上有人在招手！",
    "我看见了，是来接我们的。",
    "两人提起行李，走下了舷梯。",
];
pub(super) const CHAPTERS: [(&str, [&str; 4], [&str; 4]); 2] = [
    ("c1", FIRST, ["N1", "D1", "D2", "N2"]),
    ("c2", SECOND, ["N1", "D2", "D1", "N2"]),
];

// Deliberately different from the order of appearance in either chapter.
const VOICES: [(&str, &str, VoiceGender, &str, &str); 4] = [
    (
        "D2",
        "阿禾",
        VoiceGender::Female,
        "青年清甜，轻快亲切",
        "女 · 青年 · 清甜明亮 · 轻快亲切",
    ),
    (
        "N2",
        "报时员",
        VoiceGender::Female,
        "成熟温柔的女声，清透",
        "女 · 成熟 · 温柔清透",
    ),
    (
        "D1",
        "林舟",
        VoiceGender::Male,
        "青年男声，清朗利落",
        "男 · 青年 · 清朗利落",
    ),
    (
        "N1",
        "旁白",
        VoiceGender::Male,
        "成熟，沉稳温厚",
        "男 · 成熟 · 沉稳温厚",
    ),
];

pub(super) async fn project(root: &Path, db: &DatabaseConnection) -> anyhow::Result<()> {
    let first = FIRST.concat().len();
    let text = [FIRST, SECOND].concat().concat();
    let total = text.len();
    let digest = crate::project::hash(text.as_bytes());
    let sources = store::sources_root(root);
    std::fs::create_dir_all(&sources)?;
    std::fs::write(sources.join(format!("{digest}.txt")), text)?;
    for sql in [
        "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')".to_string(),
        format!(
            "INSERT INTO sources VALUES ('s','p',0,'novel.txt','utf-8','{digest}','{digest}.raw',{total},'{digest}','{digest}.txt',{total})"
        ),
        format!("INSERT INTO chapters VALUES ('c1','p','s',NULL,'渡口',0,{first},NULL,0,'[]')"),
        format!(
            "INSERT INTO chapters VALUES ('c2','p','s',NULL,'靠岸',{first},{total},NULL,1,'[]')"
        ),
    ] {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await?;
    }
    let origin = crate::chapter_analysis::analysis_binding(db, "p", "c1").await?;
    for (key, name, gender, profile, _) in VOICES {
        let (kind, id, human) = if key == "N1" {
            ("narrator", "", None)
        } else {
            let character: crate::chapter_analysis::Character = serde_json::from_value(json!({
                "id":key, "projectId":"p", "displayName":name,
                "status":"confirmed", "revision":1, "origin":origin, "evidence":[]
            }))?;
            db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
                "INSERT INTO characters(id,project_id,display_name,status,revision,content) VALUES (?,'p',?,'confirmed',1,?)",
                [key.into(),name.into(),serde_json::to_string(&character)?.into()])).await?;
            ("character", key, Some(gender))
        };
        let content = json!({"formatVersion":3,"evidence":{"chapters":{},"humanAge":null}, "text":profile, "provenance":{"source":"human"},
            "gender":{"human":human},"updatedAt":"1"});
        db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            "INSERT INTO character_voice_profiles(id,project_id,target_kind,character_id,revision,content) VALUES (?,'p',?,?,1,?)",
            [key.into(),kind.into(),id.into(),content.to_string().into()])).await?;
    }
    for (i, (chapter, lines, keys)) in CHAPTERS.into_iter().enumerate() {
        let version = format!("v{}", i + 1);
        let source = crate::chapter_analysis::analysis_binding(db, "p", chapter).await?;
        let mut cursor = source.start;
        let mut segments = Vec::new();
        for (key, line) in keys.into_iter().zip(lines) {
            let range = ByteRange {
                start: cursor,
                end: cursor + line.len() as u32,
            };
            cursor = range.end;
            let (kind, attribution) = if key == "N1" {
                ("narration", json!({"state":"narrator"}))
            } else {
                ("speech", json!({"state":"resolved","character_id":key}))
            };
            segments.push(
                json!({"id":format!("{chapter}-{key}"),"kind":kind,"attribution":attribution,
                "range":range,"review":"confirmed","reason":"试验脚本",
                "evidence":[{"range":range,"reason":"固定台词"}]}),
            );
        }
        assert_eq!(cursor, source.end);
        let content = json!({"formatVersion":1,"id":version, "segments":segments,
            "dependencies":{"source":source,"analysisRevision":0,"humanRevision":0,"contexts":[],
            "characters":[{"id":"D1","revision":1},{"id":"D2","revision":1},{"id":"N2","revision":1}]},
            "protections":[]});
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO analysis_versions VALUES (?,'p',?,NULL,?,'1')",
            [
                version.clone().into(),
                chapter.into(),
                content.to_string().into(),
            ],
        ))
        .await?;
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO analysis_states VALUES (?,'p',?,1,0,NULL)",
            [chapter.into(), version.into()],
        ))
        .await?;
    }
    Ok(())
}

pub(super) fn install(
    root: &Path,
    folder: &Path,
    revision: &str,
) -> anyhow::Result<Vec<(String, LibraryRole)>> {
    let source = VoiceLibrary::open(root.join("author"))?;
    let dest = VoiceLibrary::open(root.join(talechime::VOICE_LIBRARY_DIR))?;
    let rows = std::fs::read_to_string(folder.join("references.tsv"))?;
    let design = std::fs::read_to_string(folder.join("design.txt"))
        .map(|s| s.trim().to_owned())
        .ok();
    let control = TransferControl::default();
    let mut packages: Vec<PathBuf> = Vec::new();
    for (key, _, _, _, description) in VOICES {
        let text = rows
            .lines()
            .filter_map(|r| r.split_once('\t'))
            .find(|(k, _)| *k == key)
            .ok_or_else(|| anyhow::anyhow!("missing {key}"))?
            .1;
        let id = key.to_lowercase();
        let wav = std::fs::read(folder.join(format!("{key}.wav")))?;
        source.create(
            &id,
            key,
            &wav,
            text,
            Some(description),
            design
                .clone()
                .map_or(VoiceSource::Imported, VoiceSource::Designed),
        )?;
        let path = root.join(format!("{id}.voice"));
        source.export_bundle(
            &[id.parse()?],
            &path,
            ExportTarget::CreateNew,
            Default::default(),
            &control,
        )?;
        packages.push(path);
    }
    for replay in [false, true] {
        let preview = dest.inspect_import(&packages, Default::default(), &control)?;
        assert_eq!(preview.entries().len(), VOICES.len());
        let decisions = (0..VOICES.len())
            .map(|entry| ImportDecision {
                entry,
                action: ImportAction::Import,
            })
            .collect();
        let report = dest.import_selected(dest.plan_import(preview, decisions)?, &control);
        assert_eq!(report.items.len(), VOICES.len());
        for item in report.items {
            anyhow::ensure!(
                matches!(
                    (replay, item.status),
                    (false, ImportStatus::Imported) | (true, ImportStatus::AlreadyPresent)
                ),
                "import: {:?}",
                item.error
            );
        }
    }
    let mut roles = vec![];
    for (key, _, gender, _, _) in VOICES {
        let id = key.to_lowercase();
        let (original, wav) = source.load(&id)?;
        let (asset, installed) = dest.load(&id)?;
        assert_eq!(wav, installed);
        assert_eq!(asset.asset_digest(), original.asset_digest());
        assert_eq!(asset.fingerprint(), original.fingerprint());
        roles.push((
            asset.name().to_owned(),
            LibraryRole {
                id,
                gender: Some(gender),
                narrator: None,
                description: asset.description().map(str::to_owned),
                device: InferenceDevice::Metal,

                route: crate::voice_binding::CloneRoute {
                    versions: None,
                    fingerprint: asset.fingerprint().to_owned(),
                    backend: "qwen".into(),
                    model: "1.7b-base".into(),
                    revision: revision.into(),
                },
            },
        ));
    }
    println!("four private v3 packages imported, replayed and byte-checked");
    Ok(roles)
}
