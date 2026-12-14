fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cxx_build::bridge("src/lib.rs").file("src/videotoolbox.mm").std("c++17").include("src").compile("kition_media_videotoolbox");
        for framework in ["Foundation", "VideoToolbox", "CoreMedia", "CoreVideo", "CoreFoundation"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        for file in ["src/lib.rs", "src/videotoolbox.h", "src/videotoolbox.mm"] {
            println!("cargo:rerun-if-changed={file}");
        }
    }
}
