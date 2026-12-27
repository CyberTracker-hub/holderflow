// The X Layer routes live in a package of their own, so the website can serve them itself where
// there is no separate API (Vercel). This server uses the same code.
export * from "@holderflow/xlayer-api/routes";
