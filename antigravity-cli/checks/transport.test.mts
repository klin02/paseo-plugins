import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { resolveAcpTransport } from "../server/acp/transport.ts";

const pair = () => ({input: new PassThrough(), output: new PassThrough()});
test("ACP selector reproduces readline failure and resolves to a real process", () => {
  assert.throws(() => createInterface({input: ("acp" as any).input}), /input.on is not a function/);
  assert.equal(resolveAcpTransport(undefined, {transport: "acp"}), undefined);
  assert.equal(resolveAcpTransport(undefined, {transport: "ndjson"}), undefined);
  assert.equal(resolveAcpTransport(undefined, undefined), undefined);
});
test("stream injection and fallback remain supported", () => {
  const first = pair(), second = pair();
  assert.equal(resolveAcpTransport(first, {transport: "acp"}), first);
  assert.equal(resolveAcpTransport(undefined, {transport: first}), first);
  assert.equal(resolveAcpTransport(undefined, {transport: "acp", acpTransport: second}), second);
  assert.equal(resolveAcpTransport(() => first, {acpTransport: second}), first);
  assert.equal(resolveAcpTransport(undefined, {transport: () => second}), second);
  assert.equal(resolveAcpTransport(undefined, {acpTransport: () => second}), second);
});
