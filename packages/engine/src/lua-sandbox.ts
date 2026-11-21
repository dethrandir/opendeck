import {
  LUA_REGISTRYINDEX,
  LuaEngine,
  LuaEventMasks,
  LuaFactory,
  LuaLibraries,
  LuaReturn,
  LuaType,
  type LuaWasm,
} from "wasmoon";
import type { SandboxLogEntry } from "@opendeck/shared";

let sharedWasmPromise: Promise<LuaWasm> | null = null;

export async function getSharedLuaWasm(): Promise<LuaWasm> {
  if (!sharedWasmPromise) {
    sharedWasmPromise = new LuaFactory().getLuaModule();
  }
  return sharedWasmPromise;
}

export interface LuaSandboxOptions {
  maxInstructions?: number;
  timeoutMs?: number;
  memoryMaxBytes?: number;
}

const STRIPPED_GLOBALS = [
  "dofile",
  "loadfile",
  "load",
  "require",
  "collectgarbage",
  "os",
  "io",
  "package",
  "debug",
  "coroutine",
  "Promise",
  "Error",
] as const;

const ENV_FACTORY_LUA = `
local real_math = math
local real_table = table
local real_string = string
local base_G = _G

local str_mt = getmetatable("")
if type(str_mt) == "table" then
  local str_idx = str_mt.__index
  if type(str_idx) == "table" then
    local ro_str = setmetatable({}, {
      __index = str_idx,
      __newindex = function()
        error("Attempt to modify read-only string metatable")
      end,
      __pairs = function()
        return pairs(str_idx)
      end,
      __metatable = "protected",
    })
    str_mt.__index = ro_str
  end
  str_mt.__metatable = "protected"
end

local function make_ro_proxy(backing, label)
  return setmetatable({}, {
    __index = backing,
    __newindex = function()
      error("Attempt to modify read-only stdlib table: " .. label)
    end,
    __pairs = function()
      return pairs(backing)
    end,
    __metatable = "protected",
  })
end

return function()
  local env = {}
  env._G = env
  env.math = make_ro_proxy(real_math, "math")
  env.table = make_ro_proxy(real_table, "table")
  env.string = make_ro_proxy(real_string, "string")
  setmetatable(env, {
    __index = base_G,
    __metatable = "protected",
  })
  return env
end
`;

export class LuaSandbox {
  private readonly wasm: LuaWasm;
  private readonly engine: LuaEngine;
  private readonly cardEnvRefs = new Map<string, number>();
  private readonly envFactoryRef: number;
  private readonly hookStep: number;
  private readonly maxBatches: number;
  private readonly timeoutMs: number;
  private readonly hookPtr: number;
  private instructionBatches = 0;
  private deadlineMs = 0;
  private hookDepth = 0;
  private disposed = false;
  private logs: SandboxLogEntry[] = [];
  private logSeq = 0;

  private constructor(wasm: LuaWasm, options?: LuaSandboxOptions) {
    this.wasm = wasm;
    const maxInstructions = options?.maxInstructions ?? 100_000;
    this.timeoutMs = options?.timeoutMs ?? 1000;
    const memoryMaxBytes = options?.memoryMaxBytes ?? 16 * 1024 * 1024;

    this.hookStep = Math.min(1000, Math.max(100, Math.floor(maxInstructions / 20)));
    this.maxBatches = Math.max(1, Math.ceil(maxInstructions / this.hookStep));

    this.engine = new LuaEngine(wasm, {
      openStandardLibs: false,
      injectObjects: true,
      enableProxy: true,
      traceAllocations: true,
      functionTimeout: this.timeoutMs,
    });

    this.engine.global.loadLibrary(LuaLibraries.Base);
    this.engine.global.loadLibrary(LuaLibraries.Table);
    this.engine.global.loadLibrary(LuaLibraries.String);
    this.engine.global.loadLibrary(LuaLibraries.Math);

    for (const name of STRIPPED_GLOBALS) {
      this.engine.global.set(name, undefined);
    }

    this.engine.global.setMemoryMax(memoryMaxBytes);

    this.hookPtr = wasm.module.addFunction((L: number, _ar: number) => {
      this.instructionBatches += 1;
      if (
        this.instructionBatches > this.maxBatches ||
        Date.now() > this.deadlineMs
      ) {
        wasm.lua_pushstring(
          L,
          "Lua execution instruction/time limit exceeded",
        );
        wasm.lua_error(L);
      }
    }, "vii");

    const L = this.engine.global.address;
    const savedTop = this.engine.global.getTop();
    try {
      this.engine.global.loadString(ENV_FACTORY_LUA, "__sandbox_init");
      const res = this.wasm.lua_pcallk(L, 0, 1, 0, 0, null);
      if (res !== LuaReturn.Ok) {
        const msg = this.wasm.lua_tolstring(L, -1, null) || `Lua init error (${res})`;
        throw new Error(msg);
      }
      this.envFactoryRef = this.wasm.luaL_ref(L, LUA_REGISTRYINDEX);
    } finally {
      this.engine.global.setTop(savedTop);
    }
  }

  static async create(options?: LuaSandboxOptions): Promise<LuaSandbox> {
    const wasm = await getSharedLuaWasm();
    return new LuaSandbox(wasm, options);
  }

  appendLog(
    level: "log" | "error",
    message: string,
    cardId?: string,
    hook?: string,
  ): SandboxLogEntry {
    const entry: SandboxLogEntry = {
      seq: this.logSeq++,
      level,
      message,
      cardId,
      hook,
      timestamp: new Date().toISOString(),
    };
    this.logs.push(entry);
    if (this.logs.length > 500) {
      this.logs.shift();
    }
    return entry;
  }

  getLogs(): SandboxLogEntry[] {
    return [...this.logs];
  }

  hasCardScript(cardId: string): boolean {
    return this.cardEnvRefs.has(cardId);
  }

  compileCardScript(cardId: string, code: string): void {
    this.assertAlive();
    const L = this.engine.global.address;
    const savedTop = this.engine.global.getTop();
    let envRef: number | null = null;

    try {
      this.engine.global.loadString(code, cardId);
      // Stack: [chunk]
      this.wasm.lua_rawgeti(L, LUA_REGISTRYINDEX, BigInt(this.envFactoryRef));
      // Stack: [chunk, envFactory]
      const factoryRes = this.wasm.lua_pcallk(L, 0, 1, 0, 0, null);
      if (factoryRes !== LuaReturn.Ok) {
        const msg =
          this.wasm.lua_tolstring(L, -1, null) ||
          `Lua env init error (${factoryRes})`;
        throw new Error(msg);
      }
      // Stack: [chunk, env]

      this.wasm.lua_pushvalue(L, -1);
      envRef = this.wasm.luaL_ref(L, LUA_REGISTRYINDEX);
      // Stack: [chunk, env]

      this.wasm.lua_setupvalue(L, -2, 1);
      // Stack: [chunk]

      this.runWithGuard(() => {
        const res = this.wasm.lua_pcallk(L, 0, 0, 0, 0, null);
        if (res !== LuaReturn.Ok) {
          const msg = this.wasm.lua_tolstring(L, -1, null) || `Lua error (${res})`;
          throw new Error(msg);
        }
      });

      const prevRef = this.cardEnvRefs.get(cardId);
      if (prevRef !== undefined) {
        this.wasm.luaL_unref(L, LUA_REGISTRYINDEX, prevRef);
      }
      this.cardEnvRefs.set(cardId, envRef);
      envRef = null;
    } catch (err) {
      if (envRef !== null) {
        this.wasm.luaL_unref(L, LUA_REGISTRYINDEX, envRef);
      }
      throw err;
    } finally {
      this.engine.global.setTop(savedTop);
    }
  }

  hasHook(cardId: string, hookName: string): boolean {
    if (this.disposed) return false;
    const envRef = this.cardEnvRefs.get(cardId);
    if (envRef === undefined) return false;

    const L = this.engine.global.address;
    const savedTop = this.engine.global.getTop();
    try {
      this.wasm.lua_rawgeti(L, LUA_REGISTRYINDEX, BigInt(envRef));
      const t = this.wasm.lua_getfield(L, -1, hookName);
      return t === LuaType.Function;
    } finally {
      this.engine.global.setTop(savedTop);
    }
  }

  callHook(
    cardId: string,
    hookName: string,
    ctx: unknown,
    selfSnapshot: unknown,
    ...args: unknown[]
  ): unknown {
    this.assertAlive();
    const envRef = this.cardEnvRefs.get(cardId);
    if (envRef === undefined) return undefined;

    const L = this.engine.global.address;
    const savedTop = this.engine.global.getTop();
    try {
      this.wasm.lua_rawgeti(L, LUA_REGISTRYINDEX, BigInt(envRef));
      const t = this.wasm.lua_getfield(L, -1, hookName);
      if (t !== LuaType.Function) {
        return undefined;
      }
      // Remove env table below the function
      this.wasm.lua_remove(L, -2);

      this.engine.global.pushValue(ctx);
      this.engine.global.pushValue(selfSnapshot);
      for (const arg of args) {
        this.engine.global.pushValue(arg);
      }

      const nargs = 2 + args.length;
      return this.runWithGuard(() => {
        const res = this.wasm.lua_pcallk(L, nargs, 1, 0, 0, null);
        if (res !== LuaReturn.Ok) {
          const msg = this.wasm.lua_tolstring(L, -1, null) || `Lua error (${res})`;
          throw new Error(msg);
        }
        return this.engine.global.getValue(-1);
      });
    } finally {
      this.engine.global.setTop(savedTop);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const L = this.engine.global.address;
    for (const ref of this.cardEnvRefs.values()) {
      this.wasm.luaL_unref(L, LUA_REGISTRYINDEX, ref);
    }
    this.cardEnvRefs.clear();
    this.wasm.luaL_unref(L, LUA_REGISTRYINDEX, this.envFactoryRef);
    this.engine.global.close();
    this.wasm.module.removeFunction(this.hookPtr);
  }

  private runWithGuard<T>(fn: () => T): T {
    const L = this.engine.global.address;
    const isOuter = this.hookDepth === 0;
    this.hookDepth += 1;
    if (isOuter) {
      this.instructionBatches = 0;
      this.deadlineMs = Date.now() + this.timeoutMs;
      this.wasm.lua_sethook(L, this.hookPtr, LuaEventMasks.Count, this.hookStep);
    }
    try {
      return fn();
    } finally {
      this.hookDepth -= 1;
      if (isOuter) {
        this.wasm.lua_sethook(L, null, 0, 0);
      }
    }
  }

  private assertAlive(): void {
    if (this.disposed) {
      throw new Error("LuaSandbox has been disposed");
    }
  }
}
