//! Explicit local verification only. No network access.
use castglean_emotion::{Classifier, Error, FILES, Input, MAX_BATCH, MAX_TOKENS};

#[test]
#[ignore = "requires CASTGLEAN_EMOTION_DIR pointing to the pinned local snapshot"]
fn context_order_padding_and_reuse() {
    let dir = std::path::PathBuf::from(std::env::var_os("CASTGLEAN_EMOTION_DIR").unwrap());
    let paths = FILES.map(|f| dir.join(f.name).canonicalize().unwrap());
    for (file, path) in FILES.iter().zip(&paths) {
        assert!(file.verified(path).unwrap());
    }
    let [config, tokenizer, weights] = paths.each_ref().map(|p| p.as_path());
    assert!(matches!(
        Classifier::load_files([tokenizer, config, weights]),
        Err(Error::Resource("config.json"))
    ));
    let model = Classifier::load_files([config, tokenizer, weights]).unwrap();
    let a = Input {
        context: "站台上，他终于看见了失散十年的妹妹。",
        text: "“你来了。”",
    };
    let b = Input {
        context: "锁明明没坏，门边却站着那个跟踪了她半个月的陌生人。她浑身发抖。",
        ..a
    };
    let first = model.predict(a).unwrap();
    let second = model.predict(b).unwrap();
    let names =
        |p: &castglean_emotion::Prediction| p.emotions().map(|(name, _)| name).collect::<Vec<_>>();
    assert_eq!(names(&first), ["joy", "relief", "love", "caring"]);
    assert_eq!(names(&second), ["fear", "nervousness", "surprise"]);
    let batch = model.predict_batch(&[b, a, b]).unwrap();
    for (got, expected) in batch.iter().zip([&second, &first, &second]) {
        assert_eq!(got.tokens(), expected.tokens());
        assert_eq!(names(got), names(expected));
        assert!(got.tones().map(|p| p.0).eq(expected.tones().map(|p| p.0)));
        assert!(
            got.scores()
                .iter()
                .zip(expected.scores())
                .all(|(x, y)| (x - y).abs() < 1e-4)
        );
    }
    assert!(matches!(model.predict_batch(&[]), Err(Error::BatchSize)));
    assert!(matches!(
        model.predict_batch(&[a; MAX_BATCH + 1]),
        Err(Error::BatchSize)
    ));
    assert!(matches!(
        model.predict_batch(&[a, Input { text: "   ", ..a }]),
        Err(Error::Empty(1))
    ));
    let too_long = "雨".repeat(MAX_TOKENS - 2);
    assert!(matches!(
        model.predict(Input {
            text: &too_long,
            ..a
        }),
        Err(Error::TooLong(0))
    ));
    let history = "灯".repeat(600);
    let recent = "灯".repeat(MAX_TOKENS - 4);
    let one = |context| Input {
        context,
        text: "雨",
    };
    let truncated = model.predict(one(&history)).unwrap();
    assert_eq!(truncated.tokens(), MAX_TOKENS);
    assert_eq!(truncated, model.predict(one(&recent)).unwrap());
    assert_eq!(first, model.predict(a).unwrap());
}
