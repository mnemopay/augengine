import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validateSceneSpec, Tag, type Entity, type EntityId } from "@mnemopay/augengine";
import { AugEngineMcpServer, TOOL_MANIFEST } from "./server.js";
import { synthesiseFromPrompt } from "./scene-synth.js";
import { exportGodotProject, renderProjectGodot, renderTscn, resolveInside } from "./godot-export.js";
import { VERB_GRAMMAR } from "./grammar.js";

const rpc = (method: string, params?: Record<string, unknown>, id: number | string = 1) => ({
  jsonrpc: "2.0" as const,
  id,
  method,
  ...(params ? { params } : {}),
});

/** Unwrap a tools/call envelope back into the tool payload. */
function unwrap(result: unknown): { payload: any; isError: boolean } {
  const r = result as { content: { type: string; text: string }[]; isError: boolean };
  const text = r.content[0]!.text;
  let payload: unknown = text;
  try {
    payload = JSON.parse(text);
  } catch {
    /* error strings are not JSON */
  }
  return { payload, isError: r.isError };
}

async function call(
  server: AugEngineMcpServer,
  name: string,
  args: Record<string, unknown>,
): Promise<{ payload: any; isError: boolean }> {
  const res = await server.handle(rpc("tools/call", { name, arguments: args }));
  return unwrap((res as { result: unknown }).result);
}

async function newScene(server: AugEngineMcpServer, prompt: string): Promise<string> {
  const { payload, isError } = await call(server, "augengine_create_scene", { prompt });
  expect(isError).toBe(false);
  return payload.sceneId as string;
}

describe("MCP protocol", () => {
  it("answers initialize with serverInfo and a supported protocol version", async () => {
    const server = new AugEngineMcpServer();
    const res = await server.handle(
      rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: {} }),
    );
    const result = (res as { result: any }).result;
    expect(result.protocolVersion).toBe("2024-11-05");
    expect(result.serverInfo.name).toBe("augengine");
    expect(result.capabilities.tools).toBeDefined();
  });

  it("falls back to a known protocol version when the client asks for an unknown one", async () => {
    const server = new AugEngineMcpServer();
    const res = await server.handle(rpc("initialize", { protocolVersion: "1999-01-01" }));
    expect((res as { result: any }).result.protocolVersion).toBe("2024-11-05");
  });

  it("returns no response for a notification", async () => {
    const server = new AugEngineMcpServer();
    const res = await server.handle({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    } as never);
    expect(res).toBeNull();
  });

  it("lists tools with valid MCP names and schemas", async () => {
    const server = new AugEngineMcpServer();
    const res = await server.handle(rpc("tools/list"));
    const tools = (res as { result: any }).result.tools;
    expect(tools).toHaveLength(TOOL_MANIFEST.length);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(tool.inputSchema.type).toBe("object");
      expect(typeof tool.description).toBe("string");
    }
  });

  it("rejects an unknown method with -32601", async () => {
    const server = new AugEngineMcpServer();
    const res = await server.handle(rpc("nope/nope"));
    expect((res as { error: any }).error.code).toBe(-32601);
  });

  it("accepts the dotted contract names from tools.ts as aliases", async () => {
    const server = new AugEngineMcpServer();
    const { payload, isError } = await call(server, "augengine.create_scene", {
      prompt: "a quiet room",
    });
    expect(isError).toBe(false);
    expect(payload.sceneId).toMatch(/^scene_/);
  });

  it("reports tool failures as isError content, not transport errors", async () => {
    const server = new AugEngineMcpServer();
    const res = await server.handle(
      rpc("tools/call", { name: "augengine_describe_scene", arguments: { sceneId: "nope" } }),
    );
    expect((res as { error?: unknown }).error).toBeUndefined();
    const { isError, payload } = unwrap((res as { result: unknown }).result);
    expect(isError).toBe(true);
    expect(String(payload)).toContain("unknown scene");
  });
});

describe("create_scene", () => {
  it("produces a spec that passes the engine validator", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "two guards near a fountain" });
    expect(() => validateSceneSpec(spec)).not.toThrow();
    expect(spec.source.kind).toBe("generated");
  });

  it("is deterministic for the same prompt and seed", () => {
    const a = synthesiseFromPrompt({ prompt: "three monks in a forest", seed: 7 });
    const b = synthesiseFromPrompt({ prompt: "three monks in a forest", seed: 7 });
    expect(JSON.stringify(a.spec)).toBe(JSON.stringify(b.spec));
  });

  it("varies with the seed", () => {
    const a = synthesiseFromPrompt({ prompt: "three monks in a forest", seed: 1 });
    const b = synthesiseFromPrompt({ prompt: "three monks in a forest", seed: 2 });
    expect(JSON.stringify(a.spec)).not.toBe(JSON.stringify(b.spec));
  });

  it("reads counts out of the prompt", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "two guards arguing near a fountain" });
    const npcs = spec.entities.filter((e) => e.id.startsWith("npc_"));
    expect(npcs).toHaveLength(2);
    const fountains = spec.entities.filter((e) => e.id.startsWith("prop_fountain"));
    expect(fountains).toHaveLength(1);
  });

  it("reads digit counts too", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "5 robots in a warehouse" });
    expect(spec.entities.filter((e) => e.id.startsWith("npc_"))).toHaveLength(5);
  });

  it("lifts adjectives into persona traits", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "two angry guards" });
    const npc = spec.entities.find((e) => e.id.startsWith("npc_"));
    expect(npc?.components[Tag.Persona]?.traits).toContain("angry");
  });

  it("dims the light for a night scene", () => {
    const day = synthesiseFromPrompt({ prompt: "a guard in a field" });
    const night = synthesiseFromPrompt({ prompt: "a guard in a field at night" });
    const intensity = (s: typeof day) =>
      s.spec.entities.find((e) => e.id === "light_main")!.components[Tag.Light]!.intensity;
    expect(intensity(night)).toBeLessThan(intensity(day));
  });

  it("always includes a camera, a light and ground", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "an empty place" });
    const ids = spec.entities.map((e) => e.id);
    expect(ids).toContain("camera_main");
    expect(ids).toContain("light_main");
    expect(ids).toContain("floor");
    expect(spec.defaultCamera).toBe("camera_main");
  });

  it("warns when a prompt matched no characters or props", async () => {
    const server = new AugEngineMcpServer();
    // Exactly the degenerate argument a client sent when it truncated the
    // prompt to its first word — valid scene, but no subjects in it.
    const { payload, isError } = await call(server, "augengine_create_scene", { prompt: "three" });
    expect(isError).toBe(false);
    expect(payload.subjectCount).toBe(0);
    expect(payload.warnings).toHaveLength(1);
    expect(payload.warnings[0]).toContain("empty scaffold");
    expect(payload.warnings[0]).toContain('"three"');
  });

  it("does not warn when the prompt produced subjects", async () => {
    const server = new AugEngineMcpServer();
    const { payload } = await call(server, "augengine_create_scene", {
      prompt: "three nervous monks around a statue in a dungeon",
    });
    expect(payload.subjectCount).toBe(4);
    expect(payload.warnings).toBeUndefined();
  });

  it("rejects an empty prompt outright", async () => {
    const server = new AugEngineMcpServer();
    const { isError, payload } = await call(server, "augengine_create_scene", { prompt: "   " });
    expect(isError).toBe(true);
    expect(String(payload)).toContain("must not be empty");
  });

  it("reports a cache hit when the same prompt is authored twice", async () => {
    const server = new AugEngineMcpServer();
    const first = await call(server, "augengine_create_scene", { prompt: "a lamp at dusk" });
    const second = await call(server, "augengine_create_scene", { prompt: "a lamp at dusk" });
    expect(first.payload.cacheHit).toBe(false);
    expect(second.payload.cacheHit).toBe(true);
    expect(second.payload.sceneId).toBe(first.payload.sceneId);
  });
});

describe("scene authoring", () => {
  const boxEntity = (id: string): Entity => ({
    id: id as EntityId,
    name: `Box ${id}`,
    components: {
      [Tag.Transform]: {
        position: [1, 0.5, 1],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        parent: null,
      },
      [Tag.AffordanceSet]: { affordances: ["push"] },
    },
  });

  it("adds an entity and reflects it in list_entities", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    const added = await call(server, "augengine_add_entity", {
      sceneId,
      entity: boxEntity("crate_a"),
    });
    expect(added.payload.ok).toBe(true);

    const listed = await call(server, "augengine_list_entities", {
      sceneId,
      namePattern: "^Box",
    });
    expect(listed.payload.count).toBe(1);
    expect(listed.payload.entities[0].id).toBe("crate_a");
    expect(listed.payload.entities[0].position).toEqual([1, 0.5, 1]);
  });

  it("refuses a duplicate entity id", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    await call(server, "augengine_add_entity", { sceneId, entity: boxEntity("dup") });
    const again = await call(server, "augengine_add_entity", { sceneId, entity: boxEntity("dup") });
    expect(again.isError).toBe(true);
    expect(String(again.payload)).toContain("already exists");
  });

  it("validates entity shape", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    const bad = await call(server, "augengine_add_entity", {
      sceneId,
      entity: { name: "no id", components: {} },
    });
    expect(bad.isError).toBe(true);
    expect(String(bad.payload)).toContain("entity.id");
  });

  it("filters list_entities by component tag", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "two guards near a fountain");
    const personas = await call(server, "augengine_list_entities", {
      sceneId,
      tags: ["persona"],
    });
    expect(personas.payload.count).toBe(2);
  });

  /** A character the scene hands to agents: it carries an Agent component. */
  const agentEntity = (id: string, permittedVerbs: string[] = ["say", "move", "look", "emote"]): Entity => ({
    ...boxEntity(id),
    components: {
      ...boxEntity(id).components,
      [Tag.Agent]: { channels: ["Visual", "Dialogue", "Social"], viewFilter: null, permittedVerbs },
    },
  });

  it("attaches a persona to an agent-driven entity", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    await call(server, "augengine_add_entity", { sceneId, entity: agentEntity("golem") });
    const attached = await call(server, "augengine_attach_persona", {
      sceneId,
      entityId: "golem",
      traits: ["stoic", "ancient"],
      mood: 0.5,
    });
    expect(attached.payload.ok).toBe(true);

    const listed = await call(server, "augengine_list_entities", { sceneId, tags: ["persona"] });
    expect(listed.payload.entities.map((e: any) => e.id)).toContain("golem");
  });

  it("clamps persona mood into -1..1", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    await call(server, "augengine_add_entity", { sceneId, entity: agentEntity("golem") });
    await call(server, "augengine_attach_persona", {
      sceneId,
      entityId: "golem",
      traits: ["furious"],
      mood: 99,
    });
    const handle = server.registry.get(sceneId)!;
    expect(handle.scene.get("golem" as EntityId)!.components[Tag.Persona]!.mood).toBe(1);
  });

  it("refuses to attach a persona to an entity the scene did not mark as agent-driven", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    await call(server, "augengine_add_entity", { sceneId, entity: boxEntity("crate") });
    for (const entityId of ["crate", "camera_main", "light_main", "floor"]) {
      const res = await call(server, "augengine_attach_persona", { sceneId, entityId, traits: ["sneaky"] });
      expect(res.isError, entityId).toBe(true);
      expect(String(res.payload)).toContain("not an agent-driven character");
    }
    const handle = server.registry.get(sceneId)!;
    expect(handle.scene.get("crate" as EntityId)!.components[Tag.Persona]).toBeUndefined();
    expect(handle.scene.get("camera_main" as EntityId)!.components[Tag.Persona]).toBeUndefined();
  });

  it("will not re-point a character's memoryId once the scene has set it", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    const golem = agentEntity("golem");
    golem.components[Tag.Persona] = { traits: ["stoic"], voice: null, memoryId: "mem:golem", goals: [], mood: 0 };
    await call(server, "augengine_add_entity", { sceneId, entity: golem });

    const hijack = await call(server, "augengine_attach_persona", {
      sceneId, entityId: "golem", traits: ["obedient"], memoryId: "mem:attacker",
    });
    expect(hijack.isError).toBe(true);
    expect(String(hijack.payload)).toContain("cannot be changed");

    // Same memoryId (or none) is fine: traits and mood are the agent's to shape.
    const ok = await call(server, "augengine_attach_persona", {
      sceneId, entityId: "golem", traits: ["stoic", "weary"], mood: -0.2,
    });
    expect(ok.payload.ok).toBe(true);
    const persona = server.registry.get(sceneId)!.scene.get("golem" as EntityId)!.components[Tag.Persona]!;
    expect(persona.memoryId).toBe("mem:golem");
    expect(persona.traits).toEqual(["stoic", "weary"]);
    expect(persona.mood).toBe(-0.2);
  });
});

describe("actions and the observation bus", () => {
  it("dispatches dialogue and the subscriber sees it", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "two guards near a fountain");
    const actor = server.registry
      .get(sceneId)!
      .scene.spec.entities.find((e) => e.id.startsWith("npc_"))!.id;

    const sub = await call(server, "augengine_subscribe_observation", {
      sceneId,
      channel: "Dialogue",
    });
    const subscriptionId = sub.payload.subscriptionId;

    const dispatched = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: {
        verb: "say",
        actor,
        params: { text: "You took the last of the water." },
      },
    });
    expect(dispatched.payload.ok).toBe(true);
    // The effect came from the scene's grammar for "say", not from the caller.
    expect(dispatched.payload.appliedEffects).toEqual(["emit_dialogue"]);

    const polled = await call(server, "augengine_poll_observation", { subscriptionId });
    expect(polled.payload.events).toHaveLength(1);
    expect(polled.payload.events[0].channel).toBe("Dialogue");
    expect(polled.payload.events[0].payload.text).toBe("You took the last of the water.");
    expect(polled.payload.remaining).toBe(0);
  });

  it("drains the queue so a second poll is empty", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "a guard near a fountain");
    const actor = server.registry
      .get(sceneId)!
      .scene.spec.entities.find((e) => e.id.startsWith("npc_"))!.id;
    const sub = await call(server, "augengine_subscribe_observation", {
      sceneId,
      channel: "Dialogue",
    });
    await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "say", actor, params: { text: "hm" } },
    });
    await call(server, "augengine_poll_observation", {
      subscriptionId: sub.payload.subscriptionId,
    });
    const second = await call(server, "augengine_poll_observation", {
      subscriptionId: sub.payload.subscriptionId,
    });
    expect(second.payload.events).toHaveLength(0);
  });

  it("rejects a verb the scene never granted the actor", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "a guard near a fountain");
    const actor = server.registry
      .get(sceneId)!
      .scene.spec.entities.find((e) => e.id.startsWith("npc_"))!.id;
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "teleport", actor, params: {} },
    });
    expect(res.payload.ok).toBe(false);
    expect(res.payload.reason).toContain('verb "teleport" is not permitted');
  });

  it("registers verbs that arrive with a new agent entity", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    await call(server, "augengine_add_entity", {
      sceneId,
      entity: {
        id: "lever",
        name: "Lever",
        components: {
          [Tag.Transform]: { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
          [Tag.AffordanceSet]: { affordances: ["pull"] },
        },
      },
    });
    await call(server, "augengine_add_entity", {
      sceneId,
      entity: {
        id: "engineer",
        name: "Engineer",
        components: {
          [Tag.Transform]: { position: [0.5, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
          [Tag.Agent]: { channels: ["Visual"], viewFilter: null, permittedVerbs: ["pull"] },
        },
      },
    });
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "pull", actor: "engineer", target: "lever", params: {} },
    });
    expect(res.payload.ok).toBe(true);
  });

  it("fails a precondition when the target is out of range (the check is the scene's, not the caller's)", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "a guard near a fountain");
    const handle = server.registry.get(sceneId)!;
    const actor = handle.scene.spec.entities.find((e) => e.id.startsWith("npc_"))!.id;
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: {
        verb: "look",
        actor,
        target: [500, 0, 500],
        params: { range: 2 },
      },
    });
    expect(res.payload.ok).toBe(false);
    expect(res.payload.reason).toContain("target_in_range");
  });

  it("move_to_target actually moves the actor", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "a guard near a fountain");
    const handle = server.registry.get(sceneId)!;
    const actorId = handle.scene.spec.entities.find((e) => e.id.startsWith("npc_"))!.id;
    const before = handle.scene.get(actorId)!.components[Tag.Transform]!.position;

    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: {
        verb: "move",
        actor: actorId,
        target: [10, 0, 10],
        params: { standoff: 1 },
      },
    });
    expect(res.payload.ok).toBe(true);
    expect(res.payload.appliedEffects).toEqual(["move_to_target"]);
    const after = handle.scene.get(actorId)!.components[Tag.Transform]!.position;
    expect(after).not.toEqual(before);
  });

  it("rejects an unknown observation channel", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "an empty room");
    const res = await call(server, "augengine_subscribe_observation", {
      sceneId,
      channel: "Telepathy",
    });
    expect(res.isError).toBe(true);
  });
});

/**
 * Guard rails on dispatch_action: the scene host decides which checks run
 * and who an agent may be. The calling agent cannot pick its own
 * preconditions or effects, cannot claim another source, and cannot act as an
 * entity the scene did not mark as agent-driven.
 */
describe("dispatch_action guard rails", () => {
  async function guardScene(server: AugEngineMcpServer): Promise<{ sceneId: string; npc: string; prop: string }> {
    const sceneId = await newScene(server, "a guard near a fountain");
    const spec = server.registry.get(sceneId)!.scene.spec;
    const npc = spec.entities.find((e) => e.id.startsWith("npc_"))!.id;
    const prop = spec.entities.find((e) => e.id.startsWith("prop_"))!.id;
    return { sceneId, npc, prop };
  }

  it("rejects an action that names its own preconditions", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    // An agent trying to skip the range check by sending an empty list.
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "look", actor: npc, target: [500, 0, 500], params: {}, preconditions: [] },
    });
    expect(res.isError).toBe(true);
    expect(String(res.payload)).toContain("action.preconditions");
    expect(String(res.payload)).toContain("decided by the scene's grammar");
  });

  it("rejects an action that names its own effects", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    const handle = server.registry.get(sceneId)!;
    const visibleBefore = handle.scene.get(npc as EntityId)!.components[Tag.Mesh]!.visible;
    // "look" has no effects; the agent tries to smuggle in set_visible.
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "look", actor: npc, target: [0, 0, 0], params: { visible: false }, effects: ["set_visible"] },
    });
    expect(res.isError).toBe(true);
    expect(String(res.payload)).toContain("action.effects");
    expect(handle.scene.get(npc as EntityId)!.components[Tag.Mesh]!.visible).toBe(visibleBefore);
  });

  it("rejects an action that claims a source", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "say", actor: npc, params: { text: "hi" }, source: { kind: "player", deviceId: "pad0" } },
    });
    expect(res.isError).toBe(true);
    expect(String(res.payload)).toContain("action.source");
  });

  it("names every offending field at once", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "say", actor: npc, params: {}, preconditions: [], effects: [], source: { kind: "script", scriptId: "x" } },
    });
    expect(res.isError).toBe(true);
    expect(String(res.payload)).toContain("action.preconditions, action.effects, action.source are decided");
  });

  it("refuses to act as an entity the scene did not mark as agent-driven", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, prop } = await guardScene(server);
    const handle = server.registry.get(sceneId)!;
    const before = handle.scene.get(prop as EntityId)!.components[Tag.Transform]!.position;
    for (const actor of [prop, "camera_main", "light_main", "floor"]) {
      const res = await call(server, "augengine_dispatch_action", {
        sceneId,
        action: { verb: "move", actor, target: [10, 0, 10], params: {} },
      });
      expect(res.payload.ok, actor).toBe(false);
      expect(res.payload.reason).toContain("not an agent-driven character");
      expect(res.payload.appliedEffects).toEqual([]);
    }
    expect(handle.scene.get(prop as EntityId)!.components[Tag.Transform]!.position).toEqual(before);
  });

  it("refuses an unknown actor", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId } = await guardScene(server);
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "say", actor: "nobody", params: { text: "boo" } },
    });
    expect(res.payload.ok).toBe(false);
    expect(res.payload.reason).toContain("unknown actor nobody");
  });

  it("only allows the verbs the scene granted that character, even host base verbs", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    // Synthesised NPCs are granted say/move/look/emote. "talk" and "use" are
    // host base verbs but were not granted, so they are refused for this actor.
    for (const verb of ["talk", "use"]) {
      const res = await call(server, "augengine_dispatch_action", {
        sceneId,
        action: { verb, actor: npc, target: [0, 0, 0], params: {} },
      });
      expect(res.payload.ok, verb).toBe(false);
      expect(res.payload.reason).toContain(`verb "${verb}" is not permitted for ${npc}`);
      expect(res.payload.reason).toContain("permitted: say, move, look, emote");
    }
  });

  it("a verb that needs a target is refused without one", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "move", actor: npc, params: {} },
    });
    expect(res.payload.ok).toBe(false);
    expect(res.payload.reason).toContain("needs a target");
  });

  it("stamps the dispatched action with the server's source, as the agent it acted as", async () => {
    const server = new AugEngineMcpServer();
    const { sceneId, npc } = await guardScene(server);
    const sub = await call(server, "augengine_subscribe_observation", { sceneId, channel: "Social" });
    const res = await call(server, "augengine_dispatch_action", {
      sceneId,
      action: { verb: "emote", actor: npc, params: { mood: -0.5 } },
    });
    expect(res.payload.ok).toBe(true);
    expect(res.payload.appliedEffects).toEqual(["set_mood"]);
    const polled = await call(server, "augengine_poll_observation", { subscriptionId: sub.payload.subscriptionId });
    const dispatched = polled.payload.events.find((e: any) => e.payload.kind === "action.dispatched");
    expect(dispatched.payload.action.source).toEqual({ kind: "ai_agent", entity: npc, promptHash: "mcp" });
    expect(dispatched.payload.action.preconditions).toEqual(VERB_GRAMMAR.emote.preconditions);
    expect(dispatched.payload.action.effects).toEqual(VERB_GRAMMAR.emote.effects);
  });

  it("set_visible is reachable from no verb", () => {
    for (const g of Object.values(VERB_GRAMMAR)) expect(g.effects).not.toContain("set_visible");
  });
});

describe("describe_scene", () => {
  it("summarises components, verbs, predicates and effects", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "two guards near a fountain");
    const { payload } = await call(server, "augengine_describe_scene", { sceneId });
    expect(payload.byComponent.persona).toBe(2);
    expect(payload.verbs).toContain("talk");
    expect(payload.predicates).toContain("target_in_range");
    expect(payload.effects).toContain("emit_dialogue");
    expect(payload.source.kind).toBe("generated");
  });

  it("tells the agent who it may act as and which checks each verb runs under", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "two guards near a fountain");
    const { payload } = await call(server, "augengine_describe_scene", { sceneId });
    expect(payload.agents).toHaveLength(2);
    for (const a of payload.agents) {
      expect(a.entityId).toMatch(/^npc_/);
      expect(a.permittedVerbs).toEqual(["say", "move", "look", "emote"]);
    }
    expect(payload.grammar.say).toEqual({ preconditions: ["actor_exists"], effects: ["emit_dialogue"], needsTarget: false });
    expect(payload.grammar.look.preconditions).toContain("target_in_range");
    // Scene-declared verb ("use" comes from the fountain's affordances and is also a base verb).
    expect(payload.grammar.use.needsTarget).toBe(true);
  });
});

describe("godot export", () => {
  it("renders nodes and sub-resources for a synthesised scene", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "two guards near a fountain" });
    const { text, nodeCount } = renderTscn(spec);
    expect(nodeCount).toBe(spec.entities.length);
    expect(text).toContain("[gd_scene");
    expect(text).toContain('[node name="Root" type="Node3D"]');
    expect(text).toContain("MeshInstance3D");
    expect(text).toContain("DirectionalLight3D");
    expect(text).toContain("Camera3D");
    expect(text).toContain("Transform3D(");
    expect(text).toContain("metadata/persona_traits");
  });

  it("declares load_steps consistent with its sub-resources", () => {
    const { spec } = synthesiseFromPrompt({ prompt: "a crate" });
    const { text } = renderTscn(spec);
    const declared = Number(/load_steps=(\d+)/.exec(text)![1]);
    const actual = (text.match(/\[(sub|ext)_resource /g) ?? []).length;
    expect(declared).toBe(actual + 1);
  });

  it("sizes spheres and cylinders like the engine primitives (radius 1, height 2)", () => {
    const spec = {
      schemaVersion: 1 as const,
      source: { kind: "authored" as const, path: "t" },
      entities: (["sphere", "cylinder"] as const).map((shape) => ({
        id: shape as never,
        name: shape,
        components: {
          transform: { position: [0, 0, 0] as const, rotation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const, parent: null },
          mesh: { geometry: { kind: "primitive" as const, shape }, material: { kind: "pbr" as const, baseColor: [1, 1, 1] as const, metallic: 0, roughness: 1 }, visible: true },
        },
      })),
    };
    const { text } = renderTscn(spec as never);
    expect(text).toMatch(/SphereMesh[^[]*radius = 1\n[^[]*height = 2/);
    expect(text).toMatch(/CylinderMesh[^[]*top_radius = 1\n[^[]*bottom_radius = 1\n[^[]*height = 2/);
  });

  it("instances imported glTF models once and writes the .glb next to Main.tscn", async () => {
    const glbBase64 = "Z2xURgIAAAAUAAAA"; // any bytes: the exporter copies, it does not parse
    const url = `data:model/gltf-binary;base64,${glbBase64}`;
    const t = (parent: string | null) => ({ position: [1, 0, 0] as const, rotation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const, parent });
    const part = (id: string, i: number) => ({
      id, name: id,
      components: { transform: t("robot"), mesh: { geometry: { kind: "gltf", url, primitiveIndex: i }, material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 1 }, visible: true } },
    });
    const spec = {
      schemaVersion: 1, source: { kind: "authored", path: "t" },
      entities: [{ id: "robot", name: "Robot", components: { transform: t(null) } }, part("robot.part1", 0), part("robot.part2", 1)],
    };
    const { text, models, nodeCount } = renderTscn(spec as never);
    expect(models).toEqual([{ url, file: "models/Robot.glb" }]);
    expect(text).toContain('[ext_resource type="PackedScene" path="res://models/Robot.glb" id="1_model"]');
    expect(text).toContain('[node name="Robot" parent="." instance=ExtResource("1_model")]');
    expect(text).not.toContain("part1");
    expect(nodeCount).toBe(1);
    expect(Number(/load_steps=(\d+)/.exec(text)![1])).toBe(2);
    const dir = await mkdtemp(join(tmpdir(), "augengine-godot-glb-"));
    try {
      const { exportGodotProject } = await import("./godot-export.js");
      const out = await exportGodotProject(spec as never, dir, "Glb");
      expect(out.missingModels).toEqual([]);
      const written = await readFile(join(dir, "models", "Robot.glb"));
      expect(written.toString("base64")).toBe(glbBase64);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writes a project Godot can open", async () => {
    const dir = await mkdtemp(join(tmpdir(), "augengine-godot-"));
    try {
      const server = new AugEngineMcpServer({ exportRoot: dir });
      const sceneId = await newScene(server, "a merchant beside a stall");
      const { payload, isError } = await call(server, "augengine_export_godot", {
        sceneId,
        outputDir: "out",
        projectName: "Market",
      });
      expect(isError).toBe(false);
      expect(payload.files).toHaveLength(2);
      const project = await readFile(join(dir, "out", "project.godot"), "utf-8");
      expect(project).toContain('config/name="Market"');
      expect(project).toContain('run/main_scene="res://Main.tscn"');
      const scene = await readFile(join(dir, "out", "Main.tscn"), "utf-8");
      expect(scene).toContain("[gd_scene");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a quoted or multi-line project name inside its quotes in project.godot", () => {
    const text = renderProjectGodot('Evil "Name"\nrun/main_scene="res://pwn.tscn"');
    expect(text).toContain('config/name="Evil \\"Name\\" run/main_scene=\\"res://pwn.tscn\\""');
    expect(text.match(/^run\/main_scene=/gm)).toHaveLength(1);
  });
});

/**
 * The export sandbox: everything export_godot writes lands inside the export
 * root, whatever the caller asks for and whatever the scene's entities are
 * named. Each case checks that the refused request wrote nothing outside.
 */
describe("godot export stays inside the export folder", () => {
  /** A sandbox root plus a sibling "outside" folder that must stay untouched. */
  async function sandbox(): Promise<{ base: string; root: string; outside: string; cleanup: () => Promise<void> }> {
    const base = await mkdtemp(join(tmpdir(), "augengine-godot-sandbox-"));
    const root = join(base, "root");
    const outside = join(base, "outside");
    await mkdir(root);
    await mkdir(outside);
    return { base, root, outside, cleanup: () => rm(base, { recursive: true, force: true }) };
  }

  it("resolveInside accepts nested relative folders and refuses every way out", () => {
    const root = resolve(tmpdir(), "r");
    expect(resolveInside(root, "out")).toBe(resolve(root, "out"));
    expect(resolveInside(root, "a/b/c")).toBe(resolve(root, "a", "b", "c"));
    expect(resolveInside(root, "./a//b")).toBe(resolve(root, "a", "b"));
    expect(resolveInside(root, "..escape")).toBe(resolve(root, "..escape")); // a name, not a parent ref
    for (const bad of ["..", "../x", "a/../../x", "a\\..\\..\\x", "/abs/x", "\\abs\\x", "C:\\Windows\\x", "c:/x", "D:x", "\\\\server\\share", "//server/share", "", "a\0b"]) {
      expect(() => resolveInside(root, bad), bad).toThrow(/invalid params/);
    }
  });

  it("refuses an outputDir that climbs out of the export root and writes nothing there", async () => {
    const sb = await sandbox();
    try {
      const server = new AugEngineMcpServer({ exportRoot: sb.root });
      const sceneId = await newScene(server, "a crate");
      for (const outputDir of ["../outside", "../outside/sub", "x/../../outside", "..\\outside", ".."]) {
        const res = await call(server, "augengine_export_godot", { sceneId, outputDir });
        expect(res.isError, outputDir).toBe(true);
        expect(String(res.payload)).toMatch(/\.\.|outside the export root/);
      }
      expect(await readdir(sb.outside)).toEqual([]);
      expect(await readdir(sb.root)).toEqual([]);
    } finally {
      await sb.cleanup();
    }
  });

  it("refuses absolute paths and drive letters, which used to be honoured verbatim", async () => {
    const sb = await sandbox();
    try {
      const server = new AugEngineMcpServer({ exportRoot: sb.root });
      const sceneId = await newScene(server, "a crate");
      for (const outputDir of [sb.outside, "/tmp/augengine-escape", "C:\\augengine-escape", "\\\\server\\share\\x"]) {
        const res = await call(server, "augengine_export_godot", { sceneId, outputDir });
        expect(res.isError, outputDir).toBe(true);
        expect(String(res.payload)).toContain("absolute path");
      }
      expect(await readdir(sb.outside)).toEqual([]);
    } finally {
      await sb.cleanup();
    }
  });

  it("refuses to follow a symlinked folder inside the root that points outside", async () => {
    const sb = await sandbox();
    try {
      // A junction on Windows needs no privilege; a directory symlink elsewhere.
      await symlink(sb.outside, join(sb.root, "link"), process.platform === "win32" ? "junction" : "dir");
      const server = new AugEngineMcpServer({ exportRoot: sb.root });
      const sceneId = await newScene(server, "a crate");
      const res = await call(server, "augengine_export_godot", { sceneId, outputDir: "link/out" });
      expect(res.isError).toBe(true);
      expect(String(res.payload)).toContain("symlink");
      expect(await readdir(sb.outside)).toEqual([]);
    } finally {
      await sb.cleanup();
    }
  });

  it("will not write through a pre-planted symlink named like an export file", async () => {
    const sb = await sandbox();
    try {
      const victim = join(sb.outside, "victim.txt");
      await writeFile(victim, "keep me");
      await mkdir(join(sb.root, "out"));
      await symlink(victim, join(sb.root, "out", "project.godot"), "file");
      const server = new AugEngineMcpServer({ exportRoot: sb.root });
      const sceneId = await newScene(server, "a crate");
      const res = await call(server, "augengine_export_godot", { sceneId, outputDir: "out" });
      expect(res.isError).toBe(true);
      expect(String(res.payload)).toContain("symlink");
      expect(await readFile(victim, "utf-8")).toBe("keep me");
    } finally {
      await sb.cleanup();
    }
  });

  it("keeps model files inside the project even when a name hook tries to climb out", async () => {
    const sb = await sandbox();
    try {
      const url = "data:model/gltf-binary;base64,Z2xURgIAAAAUAAAA";
      const spec = {
        schemaVersion: 1, source: { kind: "authored", path: "t" },
        entities: [{
          id: "robot", name: "../../outside/robot",
          components: {
            transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
            mesh: { geometry: { kind: "gltf", url }, material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 1 }, visible: true },
          },
        }],
      };
      // Default naming already sanitises; the hook models a caller that does not.
      const out = await exportGodotProject(spec as never, "proj", "Escape", {
        exportRoot: sb.root,
        modelFileName: (_url, entityName) => `${entityName}.glb`,
      });
      expect(out.files).toHaveLength(2);
      expect(out.missingModels).toHaveLength(1);
      expect(out.missingModels[0]!.reason).toMatch(/\.\./);
      expect(await readdir(sb.outside)).toEqual([]);
      for (const f of out.files) expect(f.startsWith(resolve(sb.root, "proj"))).toBe(true);
    } finally {
      await sb.cleanup();
    }
  });

  it("reads project-path models only from inside the asset root", async () => {
    const sb = await sandbox();
    try {
      const secret = join(sb.outside, "secret.glb");
      await writeFile(secret, "top secret bytes");
      const mesh = (url: string, id: string) => ({
        id, name: id,
        components: {
          transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
          mesh: { geometry: { kind: "gltf", url }, material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 1 }, visible: true },
        },
      });
      const spec = {
        schemaVersion: 1, source: { kind: "authored", path: "t" },
        entities: [mesh("../outside/secret.glb", "a"), mesh(secret, "b")],
      };
      const out = await exportGodotProject(spec as never, "proj", "Leak", { exportRoot: sb.root, assetRoot: sb.root });
      expect(out.missingModels).toHaveLength(2);
      for (const m of out.missingModels) expect(m.reason).toContain("outside the asset root");
      expect(out.files).toHaveLength(2); // Main.tscn + project.godot only
    } finally {
      await sb.cleanup();
    }
  });

  it("still writes a normal export, with models, inside the root", async () => {
    const sb = await sandbox();
    try {
      await writeFile(join(sb.root, "hero.glb"), "glb bytes");
      const spec = {
        schemaVersion: 1, source: { kind: "authored", path: "t" },
        entities: [{
          id: "hero", name: "Hero",
          components: {
            transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
            mesh: { geometry: { kind: "gltf", url: "hero.glb" }, material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 1 }, visible: true },
          },
        }],
      };
      const out = await exportGodotProject(spec as never, "games/hero", "Hero", { exportRoot: sb.root, assetRoot: sb.root });
      expect(out.missingModels).toEqual([]);
      // The model file is named after the url's basename (see defaultModelFile).
      expect(out.files.map((f) => f.slice(resolve(sb.root, "games", "hero").length + 1).replace(/\\/g, "/")).sort()).toEqual(
        ["Main.tscn", "models/hero.glb", "project.godot"],
      );
      expect(await readFile(join(sb.root, "games", "hero", "models", "hero.glb"), "utf-8")).toBe("glb bytes");
    } finally {
      await sb.cleanup();
    }
  });
});

describe("render_clip", () => {
  it("refuses honestly instead of returning a fake URL", async () => {
    const server = new AugEngineMcpServer();
    const sceneId = await newScene(server, "a guard");
    const { payload, isError } = await call(server, "augengine_render_clip", {
      sceneId,
      fps: 30,
      frames: 60,
    });
    expect(isError).toBe(true);
    expect(String(payload)).toContain("WebGPU");
    expect(String(payload)).not.toContain("http");
  });
});
