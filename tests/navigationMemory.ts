import { Raw } from "recast-navigation";

/** The heap only ever grows in big steps, so this fills it up to the next one to see what is taken. */
export const usedNavigationBytes = () => {
  const chunk = 16_384;
  const size = Raw.Module.HEAPU8.byteLength;
  const chunks: number[] = [];
  while (Raw.Module.HEAPU8.byteLength === size) chunks.push(Raw.Module._malloc(chunk));
  for (const pointer of chunks) Raw.Module._free(pointer);
  return size - (chunks.length - 1) * chunk;
};
