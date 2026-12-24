/** Wrangler compiles imported WebAssembly ahead of time, because Workers may not compile it at run time. */
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

/** Wrangler bundles these as data. */
declare module "*.bin" {
  const data: ArrayBuffer;
  export default data;
}
