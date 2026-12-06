fn main() {
    #[cfg(all(target_os = "windows", feature = "cuda"))]
    {
        // Delay-load CUDA 13 runtime DLLs so the same binary starts cleanly on
        // machines without CUDA installed (falling back to Vulkan/CPU) while using
        // native CUDA 13 GPU acceleration whenever CUDA 13 DLLs are available.
        println!("cargo:rustc-link-lib=delayimp");
        for dll in [
            "cudart64_13.dll",
            "cublas64_13.dll",
            "cublasLt64_13.dll",
            "nvcuda.dll",
        ] {
            println!("cargo:rustc-link-arg=/DELAYLOAD:{dll}");
        }
    }
    tauri_build::build()
}
