# Repro: `DurableAgent` + editor override drops tools

When an agent is wrapped with `createDurableAgent(...)` and any override is published
via the editor, `applyStoredOverrides` returns a fork that has **lost its tools** —
even though the published override only changed instructions/model, and the tools were
declared code-owned (`editor: { tools: false }`).

## Environment
- `@mastra/core` 1.42.0, `@mastra/editor` 0.11.2
- Node 20+ (also runs on 22/26), npm
- No API key needed — the model is never invoked.

## Steps
```sh
npm install
npm start
```

## Expected
`tools on served agent: [ "ping" ]`; the served agent keeps delegating to the wrapped agent.

## Actual
```
instructions overridden: true
tools on served agent: []
served agent class: _Agent
```
The script prints `❌ REPRODUCED` and exits 1. The served fork is a bare base `_Agent`
with no tools. (The class prints as `_Agent` because the base class is declared
`var Agent = class _Agent extends MastraBase`, and the fork is built via `new _Agent({...})`.)

## Why
`DurableAgent` (`@mastra/core/dist/agent/durable/index.js`) extends `Agent`, but its
constructor forwards only `{ id, name, instructions, model }` to `super(...)` — it never
passes the wrapped agent's `tools` or `editor` into the base config. It surfaces the
wrapped agent's tools purely through an *instance-level* `listTools()` override that
delegates to `#wrappedAgent`. Critically, **`DurableAgent` does not override `__fork`**.

The editor's per-request path forks the agent:

```js
// @mastra/editor/dist/index.js — applyStoredOverrides
const fork = agent.__fork();          // inherited base Agent.__fork
```
```js
// @mastra/core — base Agent.__fork
__fork() {
  const fork = new _Agent({ ...this.#config, rawConfig: this.toRawConfig() });
  // ...
}
// base Agent constructor: this.#tools = config.tools || {}
```

Because the `DurableAgent`'s base `#config` never received the wrapped agent's tools,
`__fork` rebuilds a plain base `_Agent` whose `#tools` is `{}` — and that plain `_Agent`
no longer has the delegating `listTools()` override, so `listTools()` returns empty.
Instructions survive only because the delegating *instructions* closure was passed through
`super(...)` into `#config`.

The override's tool-restore branch never runs here either: `__getEditorConfig()` returns
`undefined` on the `DurableAgent` (the wrapped agent's `editor: { tools: false }` was never
forwarded), so `applyStoredOverrides` actually treats tools as **editable** — the opposite
of the configured intent — but the published override carried no tools, so the
`{ ...await fork.listTools(), ...storedTools }` merge branch is skipped and the empty fork
is returned as-is.

Note: even if the override *had* included tools, that merge starts from `fork.listTools()`
(the empty base fork, not the wrapped agent's `{ ping }`), so the code-owned tool would
still be lost. And tools are only the observable symptom — because the fork is a bare base
`_Agent`, **all** of `DurableAgent`'s delegating overrides (`getMemory`, `getVoice`,
`getModel`, durable streaming/workflow behavior) are dropped on the served fork.

This is the real per-request path: `mastra.getAgent()` / `resolveVersionedAgent` calls
`editor.agent.applyStoredOverrides(agent, { status })` with no special-casing for
`DurableAgent`. `EventedAgent extends DurableAgent` and inherits the same defect.

## Fix direction
Have `DurableAgent` (and `EventedAgent`) override `__fork` (and `__getEditorConfig`) so the
per-request fork delegates to / re-wraps the inner agent — preserving the wrapped agent's
tools, editor config, and other delegating behavior.
