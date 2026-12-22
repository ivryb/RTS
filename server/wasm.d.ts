/** Wrangler compiles imported WebAssembly ahead of time, because Workers may not compile it at run time. */
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
