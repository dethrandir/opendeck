import { afterEach, describe, expect, it } from "vitest";
import { LuaSandbox } from "../src/index.js";

const sandboxes: LuaSandbox[] = [];

afterEach(() => {
  while (sandboxes.length > 0) {
    sandboxes.pop()?.dispose();
  }
});

describe("LuaSandbox (wasmoon Lua 5.4)", () => {
  it("strips dangerous globals (os, io, package, debug, dofile, loadfile, load, require, coroutine)", async () => {
    const sb = await LuaSandbox.create();
    sandboxes.push(sb);

    const types: string[] = [];
    sb.compileCardScript(
      "test:probe",
      `
      function on_play(ctx, self)
        local names = { "os", "io", "package", "debug", "dofile", "loadfile", "load", "require", "coroutine", "collectgarbage" }
        for _, n in ipairs(names) do
          ctx:log(n .. ":" .. type(_G[n]))
        end
        ctx:log("math:" .. type(math) .. ",table:" .. type(table) .. ",string:" .. type(string))
      end
      `,
    );

    const logs: string[] = [];
    const ctx = Object.freeze({
      log: (msg: string) => {
        logs.push(msg);
        types.push(msg);
      },
    });
    sb.callHook("test:probe", "on_play", ctx, Object.freeze({ instanceId: "c1" }));

    for (const bad of [
      "os:nil",
      "io:nil",
      "package:nil",
      "debug:nil",
      "dofile:nil",
      "loadfile:nil",
      "load:nil",
      "require:nil",
      "coroutine:nil",
      "collectgarbage:nil",
    ]) {
      expect(types).toContain(bad);
    }
    expect(types).toContain("math:table,table:table,string:table");
  });

  it("isolates per-card _ENV so on_play functions across multiple cards do not collide", async () => {
    const sb = await LuaSandbox.create();
    sandboxes.push(sb);

    sb.compileCardScript(
      "test:card-a",
      `
      local label = "A"
      function on_play(ctx, self)
        ctx:log("from_" .. label)
      end
      `,
    );
    sb.compileCardScript(
      "test:card-b",
      `
      local label = "B"
      function on_play(ctx, self)
        ctx:log("from_" .. label)
      end
      `,
    );

    const out: string[] = [];
    const ctx = Object.freeze({ log: (m: string) => out.push(m) });
    sb.callHook("test:card-a", "on_play", ctx, Object.freeze({ instanceId: "1" }));
    sb.callHook("test:card-b", "on_play", ctx, Object.freeze({ instanceId: "2" }));
    sb.callHook("test:card-a", "on_play", ctx, Object.freeze({ instanceId: "1" }));

    expect(out).toEqual(["from_A", "from_B", "from_A"]);
  });

  it("terminates infinite loops both at compile-time and inside hook execution", async () => {
    const sb = await LuaSandbox.create({ maxInstructions: 20_000, timeoutMs: 80 });
    sandboxes.push(sb);

    expect(() =>
      sb.compileCardScript("test:compile-loop", `while true do end`),
    ).toThrow(/instruction|timeout|limit/i);

    sb.compileCardScript(
      "test:runtime-loop",
      `
      function on_play(ctx, self)
        while true do end
      end
      `,
    );
    expect(() =>
      sb.callHook("test:runtime-loop", "on_play", Object.freeze({}), Object.freeze({})),
    ).toThrow(/instruction|timeout|limit/i);
  });

  it("blocks mutation of frozen ctx and self snapshots and allows pairs(statuses)", async () => {
    const sb = await LuaSandbox.create();
    sandboxes.push(sb);

    sb.compileCardScript(
      "test:freeze",
      `
      function on_play(ctx, self)
        local okCtx = pcall(function() ctx.damage = function() end end)
        local okSelf = pcall(function() self.basePower = 999 end)
        local count = 0
        for k, v in pairs(self.statuses) do
          if v then count = count + 1 end
        end
        ctx:log(tostring(okCtx) .. "," .. tostring(okSelf) .. "," .. tostring(count))
      end
      `,
    );

    const logs: string[] = [];
    const ctx = Object.freeze({ log: (m: string) => logs.push(m) });
    const self = Object.freeze({
      instanceId: "c_1",
      basePower: 5,
      statuses: Object.freeze({ shield: true, bleeding: 2, locked: false }),
    });
    sb.callHook("test:freeze", "on_play", ctx, self);

    expect(logs).toEqual(["false,false,2"]);
  });

  it("treats JS undefined as Lua nil (falsy) and supports 1-based arrays & # operator", async () => {
    const sb = await LuaSandbox.create();
    sandboxes.push(sb);

    sb.compileCardScript(
      "test:nil-and-array",
      `
      function on_play(ctx, self)
        local missing = ctx:random_unit()
        local isNil = (missing == nil)
        local isFalsy = (not missing)
        local n = ctx:neighbors(self)
        ctx:log(tostring(isNil) .. "," .. tostring(isFalsy) .. "," .. tostring(#n) .. "," .. tostring(n[1].instanceId))
      end
      `,
    );

    const logs: string[] = [];
    const ctx = Object.freeze({
      random_unit: () => undefined,
      neighbors: () => Object.freeze([Object.freeze({ instanceId: "left_1" })]),
      log: (m: string) => logs.push(m),
    });
    sb.callHook("test:nil-and-array", "on_play", ctx, Object.freeze({ instanceId: "c1" }));

    expect(logs).toEqual(["true,true,1,left_1"]);
  });

  it("isolates _G, rawset(_G, ...), and stdlib tables (math, table, string) across cards", async () => {
    const sb = await LuaSandbox.create();
    sandboxes.push(sb);

    const cardALogs: string[] = [];
    sb.compileCardScript(
      "test:polluter",
      `
      function on_play(ctx, self)
        _G.pwned = "yes"
        rawset(_G, "pwned_raw", "yes")
        local okMath = pcall(function() math.floor = function() return 999999 end end)
        local okTable = pcall(function() table.insert = function() end end)
        local okString = pcall(function() string.sub = function() return "hacked" end end)
        local okStrMt = pcall(function() getmetatable("").__index.sub = function() return "hacked" end end)
        rawset(math, "floor", function() return 888888 end)
        ctx:log(tostring(okMath) .. "," .. tostring(okTable) .. "," .. tostring(okString) .. "," .. tostring(okStrMt))
      end
      `,
    );

    sb.compileCardScript(
      "test:victim",
      `
      function on_play(ctx, self)
        local t = { 1 }
        table.insert(t, 2)
        ctx:log(
          tostring(pwned) .. "|" ..
          tostring(_G.pwned) .. "|" ..
          tostring(pwned_raw) .. "|" ..
          tostring(math.floor(3.7)) .. "|" ..
          tostring(#t) .. "|" ..
          string.sub("hello", 1, 2) .. "|" ..
          ("world"):sub(1, 2)
        )
      end
      `,
    );

    sb.callHook(
      "test:polluter",
      "on_play",
      Object.freeze({ log: (m: string) => cardALogs.push(m) }),
      Object.freeze({ instanceId: "a" }),
    );
    const victimLogs: string[] = [];
    sb.callHook(
      "test:victim",
      "on_play",
      Object.freeze({ log: (m: string) => victimLogs.push(m) }),
      Object.freeze({ instanceId: "b" }),
    );

    expect(cardALogs).toEqual(["false,false,false,false"]);
    expect(victimLogs).toEqual(["nil|nil|nil|3|2|he|wo"]);
  });
});
