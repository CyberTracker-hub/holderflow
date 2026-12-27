// A stand-in for Supabase's REST interface, for testing the X Layer-only site locally:
//   node e2e/support/fake-supabase.mjs            (listens on 54321)
// It keeps the register in memory and answers the few requests the site's store makes.
// It checks the key, so a site that forgot to send one fails here as it would for real.
import { createServer } from "node:http";

const KEY = process.env.FAKE_SUPABASE_KEY ?? "local-test-key";
const day = 86_400_000;
const rows = [
  { address: "0x51A7ed00000000000000000000000000B17C7777", creator: "0x51a7ed00000000000000000000000000c0b17caa", name: "Birch Lodge", symbol: "BIRCH", meta: "test", tax_buy_bps: 500, tax_sell_bps: 500, tx_hash: `0x${"b1".repeat(32)}`, first_buy_wei: "250000000000000000", created_at: new Date(Date.now() - 9 * day).toISOString() },
  { address: "0x51a7ed0000000000000000000000000000d57777", creator: "0x51a7ed00000000000000000000000000c000d5aa", name: "Mud and Sticks", symbol: "MUD", meta: "test", tax_buy_bps: 300, tax_sell_bps: 300, tx_hash: `0x${"d5".repeat(32)}`, first_buy_wei: "0", created_at: new Date(Date.now() - 4 * day).toISOString() },
];

createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  const send = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body === undefined ? "" : JSON.stringify(body));
  };
  if (url.pathname !== "/rest/v1/xlayer_tokens") return send(404, { message: "not found" });
  if (request.headers.apikey !== KEY) return send(401, { message: "Invalid API key" });
  if (request.method === "POST") {
    let text = "";
    for await (const chunk of request) text += chunk;
    const row = JSON.parse(text);
    if (!rows.some((r) => r.address.toLowerCase() === row.address.toLowerCase())) rows.push({ ...row, created_at: new Date().toISOString() });
    return send(201);
  }
  const address = url.searchParams.get("address")?.replace(/^ilike\./, "").toLowerCase();
  const hash = url.searchParams.get("tx_hash")?.replace(/^eq\./, "");
  const found = rows.filter((r) => (address ? r.address.toLowerCase() === address : true) && (hash ? r.tx_hash === hash : true)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return send(200, found);
}).listen(Number(process.env.PORT ?? 54321), () => console.log("fake Supabase on", process.env.PORT ?? 54321));
