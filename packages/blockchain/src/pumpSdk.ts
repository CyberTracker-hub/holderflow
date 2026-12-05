/**
 * Loads the official Pump SDKs through their CommonJS builds.
 *
 * Their ESM builds use named imports from CommonJS dependencies (`import { BN } from
 * "@coral-xyz/anchor"`) that Node's ESM loader cannot resolve, so importing them
 * directly fails at runtime under Node, tsx and vitest. `require` sidesteps that while
 * keeping full typings.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/* eslint-disable @typescript-eslint/consistent-type-imports -- typeof import() is the only way to type a require()d module */
export const pumpSdk = require("@pump-fun/pump-sdk") as typeof import("@pump-fun/pump-sdk");
export const pumpSwapSdk = require("@pump-fun/pump-swap-sdk") as typeof import("@pump-fun/pump-swap-sdk");
