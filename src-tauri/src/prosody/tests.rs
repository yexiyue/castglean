use super::han_chars;
fn boundaries(text: &str) -> Vec<(usize, u8)> {
    let hub = std::env::var_os("HF_HUB_CACHE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::home_dir().unwrap().join(".cache/huggingface/hub"));
    super::boundaries(&hub, text)
}

#[test]
fn mixed_text_keeps_source_positions() {
    assert_eq!(
        han_chars("A中，12🦊𠀀！文"),
        [(4, '中'), (17, '𠀀'), (23, '文')]
    );
    assert!(boundaries("123…?!").is_empty());
}

#[test]
#[ignore = "requires WeTTS Baker installed in the model center"]
fn installed_baker() {
    let workers: Vec<_> = (0..4)
        .map(|_| {
            std::thread::spawn(|| {
                boundaries("“你终于来了。”她低下头，轻轻地叹了口气，“我还以为你不会来了。”")
            })
        })
        .collect();
    for worker in workers {
        assert_eq!(worker.join().unwrap(), [(18, 3), (36, 3), (60, 3), (93, 4)]);
    }
    let cuts = boundaries(
        "他站在窗前望着远处渐渐消失在夜色中的身影，心里忽然涌起一种说不出的悲凉，仿佛有什么重要的东西正在离他而去。",
    );
    assert_eq!(&cuts[..4], &[(15, 3), (27, 2), (60, 3), (69, 2)]);
    let text = "他站在窗前望着远处渐渐消失在夜色中的身影，".repeat(52);
    let cuts = boundaries(&text);
    assert!(
        cuts.iter()
            .all(|&(i, k)| text.is_char_boundary(i) && (2..=4).contains(&k))
    );
    assert!(cuts.windows(2).all(|w| w[0].0 < w[1].0));
    assert_eq!(cuts.last().unwrap().0, text.len() - 3);
}
