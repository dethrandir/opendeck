import { setAssetUrlResolverForDev } from "../game.js";

import redGuardPortrait from "../../../../packs/starter-chaos/assets/images/red-guard.svg?url";
import trollSpyPortrait from "../../../../packs/starter-chaos/assets/images/troll-spy.svg?url";
import harryPotterPortrait from "../../../../packs/starter-chaos/assets/images/harry-potter.svg?url";
import gandalfPortrait from "../../../../packs/starter-chaos/assets/images/gandalf.svg?url";
import juliusCaesarPortrait from "../../../../packs/starter-chaos/assets/images/julius-caesar.svg?url";
import ironMarshalPortrait from "../../../../packs/starter-chaos/assets/images/iron-marshal.svg?url";
import archmageTrollPortrait from "../../../../packs/starter-chaos/assets/images/archmage-troll.svg?url";

import hehehehaEmote from "../../../../packs/starter-chaos/assets/emotes/heheheha.svg?url";
import cryEmote from "../../../../packs/starter-chaos/assets/emotes/cry.svg?url";
import susEmote from "../../../../packs/starter-chaos/assets/emotes/sus.svg?url";
import gigabrainEmote from "../../../../packs/starter-chaos/assets/emotes/gigabrain.svg?url";
import ggEmote from "../../../../packs/starter-chaos/assets/emotes/gg.svg?url";

/**
 * Allowlisted gallery art. Every entry is an explicit Vite module import of a
 * checked-in starter-pack SVG; there is no path decoding, filesystem lookup or
 * `/api/v1/assets` shadow. The normal client never installs this resolver.
 */
export const GALLERY_ASSET_URLS: Readonly<Record<string, string>> = {
  "starter-chaos/assets/images/red-guard.svg": redGuardPortrait,
  "starter-chaos/assets/images/troll-spy.svg": trollSpyPortrait,
  "starter-chaos/assets/images/harry-potter.svg": harryPotterPortrait,
  "starter-chaos/assets/images/gandalf.svg": gandalfPortrait,
  "starter-chaos/assets/images/julius-caesar.svg": juliusCaesarPortrait,
  "starter-chaos/assets/images/iron-marshal.svg": ironMarshalPortrait,
  "starter-chaos/assets/images/archmage-troll.svg": archmageTrollPortrait,
  "starter-chaos/assets/emotes/heheheha.svg": hehehehaEmote,
  "starter-chaos/assets/emotes/cry.svg": cryEmote,
  "starter-chaos/assets/emotes/sus.svg": susEmote,
  "starter-chaos/assets/emotes/gigabrain.svg": gigabrainEmote,
  "starter-chaos/assets/emotes/gg.svg": ggEmote,
};

export const GALLERY_ASSET_KEYS = Object.freeze(
  Object.keys(GALLERY_ASSET_URLS),
);

export function galleryAssetUrl(
  packId: string,
  relativePath: string,
): string | null {
  return GALLERY_ASSET_URLS[`${packId}/${relativePath}`] ?? null;
}

export function installGalleryAssetResolver(): void {
  setAssetUrlResolverForDev(galleryAssetUrl);
}

export function removeGalleryAssetResolver(): void {
  setAssetUrlResolverForDev(null);
}
