import { createXLayerHandler, type XLayerEnv } from "@holderflow/xlayer-api";

/**
 * The X Layer API, served by the website itself. Used where there is no separate API server
 * (Vercel): the site and its API then share one domain.
 *
 * Off unless XLAYER_API_IN_SITE=1, so a deployment that has its own API server does not grow a
 * second, differently configured one by accident.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The image of a new token is at most 4 MB; reading a token's figures makes several calls to X Layer.
export const maxDuration = 30;

const handle = process.env.XLAYER_API_IN_SITE === "1" ? createXLayerHandler(process.env as XLayerEnv) : null;
const off = () => Response.json({ error: { code: "NOT_FOUND", message: "Route not found." } }, { status: 404 });

export const GET = (request: Request) => (handle ? handle(request) : off());
export const POST = (request: Request) => (handle ? handle(request) : off());
