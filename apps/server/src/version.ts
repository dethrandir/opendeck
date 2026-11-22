export const SERVER_VERSION = "0.1.0";

/**
 * Optional CI/git identifier. Content hash is still the authoritative rules
 * content fingerprint; this distinguishes server builds that share content.
 */
export const BUILD_ID = process.env.OPENDECK_BUILD_ID ?? "dev";
