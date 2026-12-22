/** Changed fields only: null deletes a key, objects merge, and everything else (arrays included) replaces. */
export type Patch = { [key: string]: unknown };

const isRecord = (value: unknown): value is Patch =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const own = (object: Patch, key: string) => Object.hasOwn(object, key) ? object[key] : undefined;

const isEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => isEqual(item, b[index]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .every((key) => isEqual(own(a, key), own(b, key)));
};

/** Returns undefined when nothing changed. */
const diffValue = (prev: unknown, next: unknown, path: string): unknown => {
  if (isRecord(next)) {
    if (!isRecord(prev)) return diffRecord({}, next, path);
    const patch = diffRecord(prev, next, path);
    return Object.keys(patch).length > 0 ? patch : undefined;
  }
  // JSON writes NaN and Infinity as null, so all three would silently delete the field on the client.
  if (next === null || (typeof next === "number" && !Number.isFinite(next))) {
    throw new TypeError(`View field "${path}" is ${next}, which a patch cannot represent`);
  }
  return isEqual(prev, next) ? undefined : next;
};

const diffRecord = (prev: Patch, next: Patch, path: string): Patch => {
  const patch: Patch = {};
  for (const key of Object.keys(next)) {
    if (next[key] === undefined) continue;
    const change = diffValue(own(prev, key), next[key], path ? `${path}.${key}` : key);
    if (change !== undefined) patch[key] = change;
  }
  for (const key of Object.keys(prev)) {
    if (prev[key] !== undefined && own(next, key) === undefined) patch[key] = null;
  }
  return patch;
};

const applyRecord = (prev: Patch, patch: Patch): Patch => {
  const next = { ...prev };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else if (isRecord(value)) {
      const base = own(prev, key);
      next[key] = applyRecord(isRecord(base) ? base : {}, value);
    } else next[key] = value;
  }
  return next;
};

/** Fields set to undefined count as absent, as they do in JSON. */
export const diff = <T extends object>(prev: T, next: T): Patch =>
  diffRecord(prev as Patch, next as Patch, "");

/** Leaves `prev` untouched and shares its unchanged parts with the result. */
export const apply = <T extends object>(prev: T, patch: Patch): T =>
  applyRecord(prev as Patch, patch) as T;
