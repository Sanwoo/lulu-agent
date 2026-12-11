use std::{env, path::PathBuf};

#[path = "build_audio.rs"]
mod build_audio;

/// 收集目录下直接放置的 Objective-C 源文件；新增桥接文件不再需要同步维护清单。
fn native_sources(directory: &str) -> Vec<PathBuf> {
    let mut sources: Vec<PathBuf> = std::fs::read_dir(directory)
        .unwrap_or_else(|error| panic!("Cannot read native sources in {directory}: {error}"))
        .map(|entry| entry.unwrap_or_else(|error| panic!("Cannot read {directory}: {error}")).path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "m"))
        .collect();
    sources.sort();
    sources
}

fn main() {
    build_audio::configure();
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        let mut native = cc::Build::new();
        for source in native_sources("native/ios").into_iter().chain(native_sources("native")) {
            println!("cargo:rerun-if-changed={}", source.display());
            native.file(&source);
        }
        native.flag("-fobjc-arc").flag("-fblocks").compile("lulu_native_ports");
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("ios")
        || env::var("CARGO_CFG_TARGET_ARCH").as_deref() != Ok("aarch64")
    {
        return;
    }
    let cache = PathBuf::from(
        env::var_os("LULU_LINUX_CACHE_DIR")
            .expect("Prepare the pinned iSH guest before building the iOS host"),
    );
    let ish = cache.join("openminis/deps/ish");
    let simulator = env::var("CARGO_CFG_TARGET_ABI").as_deref() == Ok("sim");
    let build = ish.join(if simulator {
        "build-ios-sim"
    } else {
        "build-ios"
    });
    let wrapper = "native/linux/ish_host.m";
    println!("cargo:rerun-if-env-changed=LULU_LINUX_CACHE_DIR");
    println!("cargo:rerun-if-changed={wrapper}");
    println!("cargo:rustc-link-search=native={}", build.display());
    for library in ["ish", "ish_emu", "fakefs"] {
        println!(
            "cargo:rerun-if-changed={}",
            build.join(format!("lib{library}.a")).display()
        );
        println!("cargo:rustc-link-lib=static={library}");
    }
    cc::Build::new()
        .file(wrapper)
        .include(&ish)
        .include(&build)
        .define("ISH_INTERNAL", "1")
        .define("GUEST_ARM64", "1")
        .define("ENGINE_ASBESTOS", "1")
        .define("ISH_JIT", "1")
        .define("ISH_JIT_NO_EMIT", "1")
        .flag("-fblocks")
        .flag("-fobjc-arc")
        .compile("lulu_ish_host");
}
