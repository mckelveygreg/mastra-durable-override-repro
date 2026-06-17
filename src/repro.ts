import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { createDurableAgent } from "@mastra/core/agent/durable";
import { createTool } from "@mastra/core/tools";
import { RequestContext } from "@mastra/core/request-context";
import { InMemoryStore } from "@mastra/core/storage";
import { MastraEditor } from "@mastra/editor";
import { z } from "zod";

const AGENT_ID = "agent";

const ping = createTool({
  id: "ping",
  description: "returns pong",
  inputSchema: z.object({}),
  execute: async () => ({ pong: true }),
});

// A normal code agent: has a tool, opts instructions into the editor, keeps tools
// code-owned. No LLM is ever called, so the model string is a descriptor only —
// no API key needed.
const inner = new Agent({
  id: AGENT_ID,
  name: AGENT_ID,
  instructions: "code instructions",
  model: "openai/gpt-4o-mini",
  tools: { ping },
  editor: { instructions: true, tools: false },
});

// Production wraps the agent for resumable streams.
const durable = createDurableAgent({ agent: inner });

const storage = new InMemoryStore();
const editor = new MastraEditor();
// Constructing Mastra binds the editor to the storage.
new Mastra({ agents: { [AGENT_ID]: durable }, storage, editor });

// --- Simulate an SME publishing an instruction override in Studio ---
const agents = await storage.getStore("agents");
if (!agents) throw new Error("agents storage domain unavailable");
await agents.create({
  agent: {
    id: AGENT_ID,
    name: AGENT_ID,
    instructions: "OVERRIDDEN INSTRUCTIONS (published in Studio)",
    model: { provider: "openai", name: "gpt-4o-mini" },
  },
});
const v1 = await agents.getLatestVersion(AGENT_ID);
if (!v1) throw new Error("expected a version immediately after create");
await agents.update({ id: AGENT_ID, activeVersionId: v1.id, status: "published" });

// --- What the Mastra server does per request (getAgentFromSystem) ---
const merged = await editor.agent.applyStoredOverrides(durable, { status: "published" });

const tools = Object.keys(await merged.listTools());
const instructions = await merged.getInstructions({ requestContext: new RequestContext() });

console.log("instructions overridden:", instructions === "OVERRIDDEN INSTRUCTIONS (published in Studio)");
console.log("tools on served agent:", tools);
console.log("served agent class:", merged.constructor.name);

if (tools.length === 0) {
  console.error("\n❌ REPRODUCED: the published override dropped the agent's tools (expected ['ping']).");
  process.exit(1);
}
console.log("\n✅ tools preserved — not reproduced (patched/fixed version?).");
