# Quick preview

The browser loads the checked-in WebAssembly module in a dedicated worker.
The Rust probe has no dependencies, imports, filesystem access or network
access. It inspects at most 65,536 bytes and returns the renderer type and
length of a complete UTF-8 prefix. The app handles file access and rendering.

Rebuild from the project root with Rust 1.101.0 and the wasm32-unknown-unknown target.

```sh
rustup target add wasm32-unknown-unknown
rustc --edition=2021 --test rust/quick-preview.rs -o /tmp/grafito-preview-tests
/tmp/grafito-preview-tests
rustc --edition=2021 --target wasm32-unknown-unknown --crate-type cdylib \
  -C opt-level=z -C panic=abort -C strip=symbols rust/quick-preview.rs \
  -o src/app/quick-preview.wasm
node --experimental-strip-types --test tests/domain/vault/quick-preview.test.ts
```

The tests instantiate the same binary that Vite ships. Ordinary builds do
not need Rust. The Space interaction was inspired by
[RustyFiles DirectLook](https://github.com/gelenmedya/rustyfiles).
The implementation here is original.
