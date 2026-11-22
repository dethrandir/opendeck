import { afterEach, describe, expect, it } from "vitest";
import { assetUrl, setAssetUrlResolverForDev } from "../src/game.js";
import {
  GALLERY_ASSET_KEYS,
  galleryAssetUrl,
  installGalleryAssetResolver,
  removeGalleryAssetResolver,
} from "../src/dev/gallery-assets.js";

afterEach(() => {
  setAssetUrlResolverForDev(null);
});

describe("gallery asset resolver", () => {
  it("keeps the normal client on the authenticated asset API", () => {
    expect(
      assetUrl("starter-chaos", "assets/images/red-guard.svg"),
    ).toBe("/api/v1/assets/starter-chaos/assets/images/red-guard.svg");
    expect(
      assetUrl("starter-chaos", "assets/emotes/gg.svg"),
    ).toBe("/api/v1/assets/starter-chaos/assets/emotes/gg.svg");
  });

  it("maps only the explicit allowlisted starter assets to imported URLs", () => {
    expect(GALLERY_ASSET_KEYS).toHaveLength(11);
    for (const key of GALLERY_ASSET_KEYS) {
      const [packId, ...pathParts] = key.split("/");
      const url = galleryAssetUrl(packId!, pathParts.join("/"));
      expect(url, key).toBeTruthy();
      expect(url, key).not.toContain("/api/v1/assets/");
    }
    expect(galleryAssetUrl("starter-chaos", "assets/images/unknown.svg")).toBeNull();
    expect(galleryAssetUrl("other-pack", "assets/images/red-guard.svg")).toBeNull();
    expect(galleryAssetUrl("starter-chaos", "scripts/gandalf.lua")).toBeNull();
    expect(galleryAssetUrl("starter-chaos", "decks/meme-wizards.json")).toBeNull();
  });

  it("installs and removes the gallery-only switch", () => {
    installGalleryAssetResolver();
    expect(assetUrl("starter-chaos", "assets/images/gandalf.svg")).toBe(
      galleryAssetUrl("starter-chaos", "assets/images/gandalf.svg"),
    );
    removeGalleryAssetResolver();
    expect(assetUrl("starter-chaos", "assets/images/gandalf.svg")).toBe(
      "/api/v1/assets/starter-chaos/assets/images/gandalf.svg",
    );
  });
});
