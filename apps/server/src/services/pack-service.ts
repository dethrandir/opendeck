import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { loadPacksFromDir, type PackRegistry } from "@opendeck/engine";

const MIME_BY_EXT: Record<string, string> = {
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".json": "application/json; charset=utf-8",
};

export type AssetResolution =
  | { ok: true; fullPath: string; contentType: string }
  | { ok: false; status: 403 | 404; code: string; message: string };

export class PackService {
  private registry: PackRegistry;

  constructor(
    private readonly packsDir: string,
    initialRegistry: PackRegistry,
  ) {
    this.registry = initialRegistry;
  }

  static async create(
    packsDir: string,
    preloaded?: PackRegistry,
  ): Promise<PackService> {
    const registry =
      preloaded ?? (await loadPacksFromDir(packsDir, { strict: false }));
    return new PackService(packsDir, registry);
  }

  getRegistry(): PackRegistry {
    return this.registry;
  }

  async reload(): Promise<PackRegistry> {
    const next = await loadPacksFromDir(this.packsDir, { strict: false });
    this.registry = next;
    return next;
  }

  resolveAsset(packId: string, rawRelPath: string): AssetResolution {
    const pack = this.registry.packs.get(packId);
    if (!pack) {
      return {
        ok: false,
        status: 404,
        code: "PACK_NOT_FOUND",
        message: `Pack not found: ${packId}`,
      };
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(rawRelPath);
    } catch {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_ASSET_PATH",
        message: "Malformed asset path",
      };
    }

    if (
      !decoded ||
      decoded.includes("\0") ||
      decoded.includes("\\") ||
      path.isAbsolute(decoded)
    ) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_ASSET_PATH",
        message: "Asset path escapes pack directory",
      };
    }

    const segments = decoded.split("/");
    if (segments.some((s) => s === "..")) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_ASSET_PATH",
        message: "Asset path traversal is forbidden",
      };
    }

    const resolvedRoot = path.resolve(pack.rootDir);
    const candidate = path.resolve(resolvedRoot, decoded);
    const rel = path.relative(resolvedRoot, candidate);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_ASSET_PATH",
        message: "Asset path escapes pack directory",
      };
    }

    if (!existsSync(candidate)) {
      return {
        ok: false,
        status: 404,
        code: "ASSET_NOT_FOUND",
        message: "Asset not found",
      };
    }

    const realRoot = realpathSync(resolvedRoot);
    const realFile = realpathSync(candidate);
    const realRel = path.relative(realRoot, realFile);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_ASSET_PATH",
        message: "Symlink escapes pack directory",
      };
    }

    if (!statSync(realFile).isFile()) {
      return {
        ok: false,
        status: 404,
        code: "ASSET_NOT_FOUND",
        message: "Asset is not a file",
      };
    }

    const ext = path.extname(realFile).toLowerCase();
    const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
    return {
      ok: true,
      fullPath: realFile,
      contentType,
    };
  }
}
