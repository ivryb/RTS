import { expect, test } from "bun:test";
import { parseClientMessage, parseRoomCode } from "./protocol";

const LIMIT = 8_192;
const token = "0123456789abcdef";
const parse = (message: unknown) => parseClientMessage(JSON.stringify(message), LIMIT);

test("valid messages come through with unknown fields removed", () => {
  expect(parse({ t: "hello", version: 1, token, name: "  Ivan ", admin: true }))
    .toEqual({ t: "hello", version: 1, token, name: "Ivan" });
  expect(parse({ t: "ready", ready: false })).toEqual({ t: "ready", ready: false });
  expect(parse({ t: "options", options: { map: 2 } })).toEqual({ t: "options", options: { map: 2 } });
  expect(parse({ t: "command", id: "c1", command: { type: "move" } }))
    .toEqual({ t: "command", id: "c1", command: { type: "move" } });
  expect(parse({ t: "ping", at: 12.5 })).toEqual({ t: "ping", at: 12.5 });
  expect(parse({ t: "leave" })).toEqual({ t: "leave" });
});

test.each([
  ["null", null],
  ["an array", [{ t: "leave" }]],
  ["a string", "leave"],
  ["no type", {}],
  ["an unknown type", { t: "kick" }],
  ["a type inherited from Object", { t: "constructor" }],
  ["hello without a version", { t: "hello", token, name: "Ivan" }],
  ["hello with a text version", { t: "hello", version: "1", token, name: "Ivan" }],
  ["hello with a fractional version", { t: "hello", version: 1.5, token, name: "Ivan" }],
  ["hello with a short token", { t: "hello", version: 1, token: "short", name: "Ivan" }],
  ["hello with a long token", { t: "hello", version: 1, token: "x".repeat(4_097), name: "Ivan" }],
  ["hello with a blank name", { t: "hello", version: 1, token, name: "   " }],
  ["hello with a long name", { t: "hello", version: 1, token, name: "x".repeat(33) }],
  ["ready as text", { t: "ready", ready: "yes" }],
  ["options without options", { t: "options" }],
  ["a command without an id", { t: "command", command: {} }],
  ["a command with an empty id", { t: "command", id: "", command: {} }],
  ["a command with a long id", { t: "command", id: "x".repeat(65), command: {} }],
  ["a command without a command", { t: "command", id: "c1" }],
  ["a ping without a time", { t: "ping", at: null }],
])("%s is refused", (_, message) => {
  expect(parse(message)).toBeUndefined();
});

test("broken JSON and binary data are refused", () => {
  expect(parseClientMessage('{"t":"leave"', LIMIT)).toBeUndefined();
  expect(parseClientMessage("", LIMIT)).toBeUndefined();
  expect(parseClientMessage(new ArrayBuffer(8), LIMIT)).toBeUndefined();
});

test("the size limit counts bytes, not characters", () => {
  const text = JSON.stringify({ t: "command", id: "c1", command: "ж".repeat(100) });
  const bytes = new TextEncoder().encode(text).byteLength;
  expect(bytes).toBeGreaterThan(text.length);
  expect(parseClientMessage(text, bytes)).toBeDefined();
  expect(parseClientMessage(text, bytes - 1)).toBeUndefined();
  expect(parseClientMessage(text, text.length)).toBeUndefined();
});

test("room codes are accepted however they are typed, and nothing else is", () => {
  expect(parseRoomCode(" ab2c9z ")).toBe("AB2C9Z");
  for (const input of ["", "AB2C9", "AB2C9ZZ", "AB2C9O", "AB2C91", "AB/C9Z"]) {
    expect(parseRoomCode(input)).toBeUndefined();
  }
});
