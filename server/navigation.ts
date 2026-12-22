import createRecastModule from "@recast-navigation/wasm/wasm";
// The package does not export its .wasm file, so this names it by path.
import recastWasm from "../node_modules/@recast-navigation/wasm/dist/recast-navigation.wasm.wasm";
import type { NavigationModuleFactory } from "../src/sim/navigation";

/** Recast built from the WebAssembly bundled with the Worker, where the default loader is not allowed to run. */
export const cloudflareNavigationModule = (() => createRecastModule({
  instantiateWasm(
    imports: WebAssembly.Imports,
    receiveInstance: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
  ) {
    const instance = new WebAssembly.Instance(recastWasm, imports);
    receiveInstance(instance, recastWasm);
    return instance.exports;
  },
})) as NavigationModuleFactory;
