# DAM read API, version 1

Everything a dam's page shows, as JSON. Read-only, no key, no wallet. Base path: `/v1/dam`. The `v1` in the path is the version: a change that would break a reader gets a new path, and this one keeps answering.

This file covers the routes added with DAM V2. The routes from before it (`/status`, `/river`, `/tokens/:mint`, `/tokens/:mint/activity`, `/tokens/:mint/receipts/:id`, `/tokens/:mint/calendar`, `/race`, `/big`, `/compare`, `/replay`) are described in [DAM.md](./DAM.md) and work as before.

## Conventions

- **Amounts** are integer strings in base units: lamports for SOL (9 decimals), the token's own base units for tokens (`decimals` says how many). Nothing is a float.
- **Prices** are `priceE12` strings: quote base units per one token base unit, times 10^12. To get SOL per whole token: `priceE12 / 10^12 × 10^(tokenDecimals − 9)`.
- **Shares** are basis points (`…Bps`, 10,000 = 100%) or parts per million (`…Ppm`, 1,000,000 = 100%).
- **Times** are ISO 8601 in UTC.
- **Every answer** carries `asOf` (when it was read), `network` and `simulated`. A simulated event never has a `signature`; it has a `simRef`, which is a reference in the test data and not a transaction.
- **What is not connected says so**: on a deployment without market data, a reward pot or a Shield key, the route answers `200` with `"available": false` and a `reason`, instead of inventing figures. Trading is the exception: asking for a quote there answers `501`.

## Limits

- The real API allows 240 requests a minute per client, over all routes together. Past that it answers `429`. The local demo server has no limit.
- Lists are capped: the Explorer returns at most 100 events a page, trades at most 200.
- Request bodies are at most 100 kB.

## Errors

Every error has the same shape, and the HTTP status says what kind:

```json
{ "error": { "code": "NOT_FOUND", "message": "Dam not found." } }
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | A parameter is missing or malformed. |
| 404 | `NOT_FOUND` | No dam, launch or quote with that id; or a demo-only route on a real deployment. |
| 409 | `QUOTE_EXPIRED`, `PRICE_MOVED`, `INSUFFICIENT_FUNDS`, `NO_ROUTE` | A simulated order that cannot be filled. Nothing was traded. |
| 409 | `REWARDS_OFF`, `NOT_ELIGIBLE`, `WRONG_RECIPIENT`, `UNVERIFIED_RECIPIENT`, `UNFUNDED`, `NOTHING_TO_CLAIM` | A reward claim that is not paid. Nothing was paid. |
| 429 | | Too many requests. |
| 501 | `TRADING_NOT_CONNECTED` | A quote was asked for on a deployment with no trading route. |

## Explorer

`GET /v1/dam/explorer?q=&mint=&kinds=&cursor=&limit=`

One page of events over every dam, newest first. All parameters are optional.

- `q`: a mint, a vault address, a transaction signature (or a simulated event's reference), or a cycle id `cycle:<mint>:<number>`. `match` says what it was read as.
- `mint`: only this dam.
- `kinds`: comma-separated, any of `FEE`, `CYCLE`, `BUY`, `WAIT`, `BURN`, `LIQUIDITY`, `PERMANENT_SECTION`, `LOCK_TIMED`, `PROBLEM`, `LEGACY`.
- `limit`: 1 to 100, default 25. `cursor`: the `nextCursor` of the page before. `nextCursor` is `null` on the last page. Paging never repeats an event.

An event's `id` is its receipt id: `GET /v1/dam/tokens/<mint>/receipts/<id>` returns the receipt, and the site shows it at `/dam/<mint>/receipt/<id>`.

```json
{
  "query": "",
  "match": null,
  "items": [
    {
      "id": "burn-buy-7-1",
      "kind": "TOKENS_BURNED",
      "at": "2026-12-23T09:42:59.589Z",
      "simulated": true,
      "signature": null,
      "simRef": "sim:buy:SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3:7:1:BURN:0",
      "cycle": null,
      "title": "Tokens burned",
      "summary": "t:38474863522282",
      "tone": "BURN",
      "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
      "name": "Timber",
      "symbol": "TMBR",
      "network": "simulation"
    },
    {
      "id": "cycle-7",
      "kind": "CYCLE_OPENED",
      "at": "2026-12-23T09:42:59.589Z",
      "simulated": true,
      "signature": null,
      "simRef": null,
      "cycle": 7,
      "title": "Cycle 7 allocated",
      "summary": "q:80000000000",
      "tone": "CYCLE",
      "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
      "name": "Timber",
      "symbol": "TMBR",
      "network": "simulation"
    }
  ],
  "nextCursor": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3:cycle-7",
  "total": 49,
  "kinds": [
    "FEE",
    "CYCLE",
    "…"
  ],
  "asOf": "2026-12-27T21:16:54.111Z",
  "network": "simulation",
  "simulated": true
}
```

## Market (Terminal)

`GET /v1/dam/tokens/:mint/market?interval=1m|5m|15m|1h|4h|1d`

Price, the four changes, volume, liquidity, market cap and fully diluted value, migration, and up to 240 candles. `changePpm` is `null` for a period the token is younger than. `liquidity` is `null` while the token is on the curve. Market cap is price times the supply that can trade (after burns, less what the dam holds); fully diluted is price times the whole supply left after burns.

**In this build the figures are a simulated tape** (`"simulated": true`, and `note` says so). On a real deployment the route answers `"available": false`.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "available": true,
  "interval": "1h",
  "name": "Timber",
  "symbol": "TMBR",
  "decimals": 6,
  "quote": {
    "symbol": "SOL",
    "decimals": 9
  },
  "venue": "POOL",
  "priceE12": "1045520607",
  "changePpm": {
    "m5": 45423,
    "h1": 42490,
    "h4": 41205,
    "h24": 41744
  },
  "volume24h": "1396092283071",
  "trades24h": 1215,
  "liquidity": "27323141479546",
  "marketCap": "840078415329",
  "fullyDiluted": "840240558299",
  "supply": {
    "total": "1000000000000000",
    "burned": "196342422451085",
    "heldByDam": "155083475591",
    "circulating": "803502494073324"
  },
  "migration": {
    "progressBps": 10000,
    "migratedAt": "2026-12-08T03:15:00.000Z",
    "venueAfter": "PumpSwap"
  },
  "candles": [
    {
      "t": "2026-12-17T21:00:00.000Z",
      "o": "995971000",
      "h": "998081000",
      "l": "995252000",
      "c": "996207000",
      "v": "37576121261",
      "n": 40
    },
    {
      "t": "2026-12-17T22:00:00.000Z",
      "o": "997384000",
      "h": "997661000",
      "l": "994057000",
      "c": "994802000",
      "v": "64806592771",
      "n": 46
    },
    "…"
  ],
  "delayed": false,
  "note": "Simulated market tape: generated from the token's mint so th…",
  "asOf": "2026-12-27T21:16:54.186Z",
  "network": "simulation",
  "simulated": true
}
```

`GET /v1/dam/tokens/:mint/trades?limit=50`: the newest trades, newest first. A trade's `id` is stable, so a reader that polls never sees one twice.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "available": true,
  "items": [
    {
      "id": "demo-trade-6ccbd159-c1e0-463e-a830-5402c748a810",
      "at": "2026-12-27T21:15:50.119Z",
      "side": "BUY",
      "quote": "5000000000",
      "base": "4782306501110",
      "priceE12": "1045520607",
      "trader": "SimGeCkEbJTFKNVacLV3NVexu9k3FRatuL1GBkUkQxh",
      "venue": "POOL",
      "mine": true,
      "simulated": true
    },
    {
      "id": "sim-trade-UH1BtNer-29973433-1",
      "at": "2026-12-27T21:13:34.000Z",
      "side": "SELL",
      "quote": "322580379",
      "base": "322273252590",
      "priceE12": "1000953000",
      "trader": "SimqLh2sDTrGcXukrETKeDXS4mRCBui8xa7GVjLX2Sa",
      "venue": "POOL",
      "mine": false,
      "simulated": true
    }
  ],
  "asOf": "2026-12-27T21:16:54.192Z",
  "network": "simulation",
  "simulated": true
}
```

`GET /v1/dam/tokens/:mint/holders`: the 20 largest holders, the top-10 share, the creator's holding, and which addresses are left out of the shares and why.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "available": true,
  "items": [
    {
      "address": "Simq8jLVXZ1HoJVHf9bvTMe7EvU5AYD4Dn5irRqxxyz",
      "balance": "200000000000000",
      "label": "Pool",
      "excluded": true,
      "shareBps": null,
      "you": false
    },
    {
      "address": "1nc1nerator11111111111111111111111111111111",
      "balance": "196342422451085",
      "label": "Burned",
      "excluded": true,
      "shareBps": null,
      "you": false
    },
    "…"
  ],
  "holders": 35,
  "top10ShareBps": 6362,
  "creator": {
    "address": "SimuDX5fzMhGjGtop2BQ7pXsvZGAS8iCFst29ER8jnP",
    "balance": "33856489917513",
    "shareBps": 560
  },
  "countedSupply": "603502494073324",
  "excluded": [
    {
      "label": "Pool",
      "reason": "Tokens in the pool belong to nobody: they are what the market trades against."
    },
    {
      "label": "Burned",
      "reason": "Burned tokens no longer exist for anyone."
    },
    "…"
  ],
  "rule": "Shares are of the supply left after the three exclusions. No…",
  "note": "Simulated holders: generated from the token's mint. They are not holder data.",
  "asOf": "2026-12-27T21:16:54.193Z",
  "network": "simulation",
  "simulated": true
}
```

`GET /v1/dam/markets`: one row per dam (creator, venue, 24-hour volume, liquidity, progress to migration) for lists that filter and sort.

`POST /v1/dam/tokens/:mint/quote` with `{ "side": "BUY" | "SELL", "amount": "<base units of what is paid in>", "slippageBps": 100 }`: a fresh quote, valid until `expiresAt`. Demo only; `501` elsewhere.

```json
{
  "quoteId": "e928ee59-fc14-45c6-86f8-16ea05fbdeed",
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "side": "BUY",
  "input": "1000000000",
  "expectedOut": "956042314509",
  "minOut": "946481891363",
  "impactPpm": 74,
  "slippageBps": 100,
  "tradeFee": "2500000",
  "networkFee": "5000",
  "priceBeforeE12": "1043287684",
  "venue": "POOL",
  "fetchedAt": "2026-12-27T21:16:54.195Z",
  "expiresAt": "2026-12-27T21:17:14.195Z",
  "simulated": true
}
```

## Intelligence

`GET /v1/dam/tokens/:mint/intelligence`

The Liquidity Health Score with its three parts and the measurements it rests on, price impact at five order sizes, the last decisions with their reasons and receipt ids, the next buyback, the liquidity job, and execution analytics for the latest cycle. `health.score` is `null` with `"status": "INSUFFICIENT_DATA"` when there are too few fresh measurements; `health.stale` says when the newest is older than the engine accepts. The score describes liquidity and is not a statement about safety.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "health": {
    "status": "OK",
    "score": 98,
    "parts": [
      {
        "name": "Depth",
        "max": 40,
        "points": 40,
        "explanation": "The pool holds 100% of the depth that earns full marks (2,500 reference orders)."
      },
      {
        "name": "Price impact",
        "max": 40,
        "points": 37.6,
        "explanation": "The reference order moves the price 0.03%. No points at 0.50% or more, all of them at 0%."
      },
      "…"
    ],
    "reason": "From 3 measurements of the reference order in the token's own pool.",
    "measurements": 3,
    "newestAtMs": 1798018918589,
    "newestAt": "2026-12-23T09:41:58.589Z",
    "ageSeconds": 387398,
    "stale": true,
    "disclaimer": "The score describes liquidity as measured. It is not a state…"
  },
  "depth": [
    {
      "order": "1000000000",
      "impactPpm": 74,
      "expectedOut": "956042314509",
      "tradeFee": "2500000"
    },
    {
      "order": "4000000000",
      "impactPpm": 292,
      "expectedOut": "3823331837115",
      "tradeFee": "10000000"
    },
    "…"
  ],
  "depthSource": "The token's own pool as it stands now.",
  "volatility": {
    "ppm": 8000,
    "measured": true,
    "source": "sim-quote"
  },
  "tape": {
    "volume24h": "1396092283071",
    "twap1hE12": "1003676216"
  },
  "regime": "NORMAL",
  "nextBuyback": {
    "state": "PLANNED",
    "reason": "The budget is evaluated at the next look: one order, several, or wait.",
    "available": "230000",
    "orders": [],
    "nextEvaluationAt": null
  },
  "waiting": [],
  "liquidityJob": null,
  "decisions": [
    {
      "receiptId": "fill-buy-7-1",
      "kind": "BUYBACK_FILLED",
      "at": "2026-12-23T09:42:59.589Z",
      "title": "Buyback",
      "reason": "Bought with one order of the single-order plan; measured impact 0.29%."
    },
    {
      "receiptId": "cycle-7",
      "kind": "CYCLE_OPENED",
      "at": "2026-12-23T09:42:59.589Z",
      "title": "Cycle 7 allocated",
      "reason": "Not every recent measurement (0.03%, 0.03%, 0.03%) is at or …"
    },
    "…"
  ],
  "execution": {
    "cycle": 7,
    "cycleId": "cycle:SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3:7",
    "regime": "NORMAL",
    "orders": 1,
    "budget": "40000000000",
    "spent": "39999990000",
    "otherCosts": "5000",
    "tokens": "38474863522282",
    "costPerTokenE12": "1039639685",
    "referenceE12": "1036594450",
    "twapE12": "1036594450",
    "vsReferenceBps": 29.37,
    "vsTwapBps": 29.37,
    "durationMs": 0,
    "executedBps": 9999,
    "worseThanReference": true,
    "referenceRule": "The pool's price before the cycle's first order. TWAP: the p…"
  },
  "limits": {
    "maxImpactPpm": 3500,
    "maxParts": 8,
    "referenceOrder": "4000000000",
    "windowMinutes": 30,
    "confirmations": 3
  },
  "asOf": "2026-12-27T21:16:54.203Z",
  "network": "simulation",
  "simulated": true
}
```

`POST /v1/dam/simulate/market` with `{ "volume", "creatorFeeBps", "poolQuote" | null, "volatilityPpm" | null, "tradeFeeBps"?, "networkFee"?, "forceRegime"? }`: the Market Simulator. Works on every deployment; reads no balance and places no order.

```json
{
  "creatorFees": "100000000000",
  "own": "80000000000",
  "bigDam": "20000000000",
  "regime": "LOW",
  "regimeReason": "First reading: 0.29%, 0.29%, 0.29%, all at or above 0.25%.",
  "buyback": "20000000000",
  "liquidity": "52000000000",
  "reservoir": "8000000000",
  "referenceImpactPpm": 2901,
  "plan": {
    "decision": "SPLIT",
    "orders": [
      "4000000000",
      "4000000000",
      "…"
    ],
    "tokens": "19892276231150",
    "tradeFees": "50000000",
    "networkFees": "25000",
    "unused": "0",
    "reason": "5 equal orders, each inside the 0.35% limit, re-quoted before each one."
  },
  "liquidityStatus": "READY",
  "reconciles": true,
  "note": "A simulation in a pool of its own. It reads no balance and places no order.",
  "simulated": true
}
```

## Shield

`GET /v1/dam/shield/:query` (a mint, or a transaction or event reference): the signed launch terms, the checks, and the comparison with the registered setup. `checks.enforcedOnChain` is always `false` in this build: it is an off-chain attestation. `?tamper=recipient|split|network` (demo only) returns a copy with one thing changed, to show a failing check.

`GET /v1/dam/shield/keys`: the public keys, to verify a signature without DAM.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "available": true,
  "name": "Timber",
  "symbol": "TMBR",
  "tampered": null,
  "attestation": {
    "terms": {
      "version": 1,
      "purpose": "LAUNCH_TERMS",
      "network": "simulation",
      "programId": "SimUFGRov2shHZkWoBFDH2uVgPbHwtXVy3pUucssk7L",
      "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
      "creator": "SimuDX5fzMhGjGtop2BQ7pXsvZGAS8iCFst29ER8jnP",
      "recipients": [
        {
          "role": "OWN_DAM",
          "address": "SimuZ7mTZWMrQrGwXxA7jDzS1mS6pHc6CY7UxSyEh9C",
          "shareBps": 8000
        },
        {
          "role": "BIG_DAM",
          "address": "Simkun62PBvcmp6icDHRuLU2wXLyBG8eVRMWrkvgxgi",
          "shareBps": 2000
        }
      ],
      "ruleVersion": "dam-rules-test-1",
      "nonce": "launch:SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
      "issuedAt": "2026-12-07T21:15:33.113Z",
      "expiresAt": "2026-12-07T21:25:33.113Z"
    },
    "algorithm": "ML-DSA-65",
    "keyId": "e60cdd1f8c3d3401",
    "signature": "06508009b2ddea186b825a860e99ecd25483ddc8b3ab5a2b502ef7610ee2…"
  },
  "signedText": "{\"version\":1,\"purpose\":\"LAUNCH_TERMS\",\"network\":\"simulation\"…",
  "key": {
    "keyId": "e60cdd1f8c3d3401",
    "label": "Test key",
    "test": true,
    "algorithm": "ML-DSA-65",
    "standard": "NIST FIPS 204",
    "publicKey": "2af7da94eec3c4cebcf2aa86b696d217bab39bf3a8669d48523a7844a122…",
    "validFrom": "2026-01-01T00:00:00.000Z",
    "validTo": null
  },
  "checks": {
    "signatureValid": true,
    "keyValidAtIssue": true,
    "validAsRecord": true,
    "setupMatches": true,
    "enforcedOnChain": false
  },
  "expired": true,
  "usableForNewLaunch": false,
  "problems": [
    "The approval has expired, so it cannot be used for anything new.",
    "The approval has already been used once."
  ],
  "differences": [],
  "enforcement": "OFF_CHAIN_ATTESTATION",
  "enforcementLabel": "Off-chain attestation",
  "note": "Signed with a test key in the local demo. It shows how the c…",
  "asOf": "2026-12-27T21:16:54.225Z",
  "network": "simulation",
  "simulated": true
}
```

## Rewards

`GET /v1/dam/tokens/:mint/rewards`: whether a reward pot is on, what funded it, each settled period with its rule and exclusions, and the claims paid.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "available": true,
  "enabled": true,
  "source": "A separate simulated reward pot. No dam vault, no creator fe…",
  "funded": "10000000000",
  "paid": "78619529",
  "balance": "9921380471",
  "periods": [
    {
      "id": "period-1",
      "pot": "10000000000",
      "start": "2026-12-20T21:15:50.502Z",
      "end": "2026-12-27T21:15:50.502Z",
      "snapshotAt": "2026-12-27T21:15:50.502Z",
      "rule": "Each counted address receives the pot times its balance, div…",
      "excluded": [
        {
          "address": "Simq8jLVXZ1HoJVHf9bvTMe7EvU5AYD4Dn5irRqxxyz",
          "reason": "Pool"
        },
        {
          "address": "1nc1nerator11111111111111111111111111111111",
          "reason": "Burned"
        },
        "…"
      ],
      "eligibleTotal": "608284800574434",
      "holders": 32,
      "remainder": "16",
      "top": [
        {
          "holder": "SimQAedhBXHn1tjvtefAbZbEzH4H7GzmFqbVm1BDe5N",
          "balance": "91042468066529",
          "amount": "1496707923"
        },
        {
          "holder": "Sim5MyU7BLXd6SmbzeYAWvpAWTwvVN4W5mg4noRtiMj",
          "balance": "60645637371423",
          "amount": "996994126"
        },
        "…"
      ],
      "yours": "78619529"
    }
  ],
  "claims": [
    {
      "id": "reward:period-1:SimGeCkEbJTFKNVacLV3NVexu9k3FRatuL1GBkUkQxh",
      "periodId": "period-1",
      "holder": "SimGeCkEbJTFKNVacLV3NVexu9k3FRatuL1GBkUkQxh",
      "amount": "78619529",
      "at": "2026-12-27T21:15:50.665Z",
      "simulated": true
    }
  ],
  "you": {
    "address": "SimGeCkEbJTFKNVacLV3NVexu9k3FRatuL1GBkUkQxh",
    "earned": "78619529",
    "paid": "78619529",
    "available": "0"
  },
  "asOf": "2026-12-27T21:16:54.233Z",
  "network": "simulation",
  "simulated": true
}
```

## Connect

`GET /v1/dam/connect/:mint`: `READ_ONLY`, `ELIGIBLE` or `UNSUPPORTED` for an existing token, with the reasons, what could be turned on, what it would change, and what proof of control a change would need. It only reads.

```json
{
  "mint": "SimUH1BtNerF8JJ5U6krxxvFesfeDVWB8JQe2EFE4c3",
  "status": "ELIGIBLE",
  "label": "Eligible",
  "reasons": [
    "The token's creator fees are already locked 80/20 to its own dam and The Big DAM."
  ],
  "split": {
    "status": "LOCKED_80_20",
    "label": "80/20 locked",
    "ownBps": 8000,
    "bigDamBps": 2000,
    "otherBps": 0,
    "reason": "Both receivers were verified and the split is final."
  },
  "features": [
    {
      "name": "Public dam page",
      "available": true,
      "reason": "Built from public data. No wallet and no permission are needed."
    },
    {
      "name": "Explorer and receipts",
      "available": true,
      "reason": "Every event DAM can read for this token gets a receipt."
    },
    "…"
  ],
  "proofNeeded": null,
  "consequences": [
    "Nothing about the fee split changes: it is already final.",
    "No new mint is created."
  ],
  "token": {
    "name": "Timber",
    "symbol": "TMBR",
    "network": "simulation",
    "tokenProgram": "sim-token",
    "pool": "Simq8jLVXZ1HoJVHf9bvTMe7EvU5AYD4Dn5irRqxxyz",
    "feeSource": "PUMP_CREATOR_FEES",
    "feeAuthority": null,
    "knownHere": true
  },
  "asOf": "2026-12-27T21:16:54.235Z",
  "network": "simulation",
  "simulated": true
}
```

## Demo-only routes

These exist only in `pnpm demo` and answer `404` on a real deployment. None signs or sends anything.

- `POST /v1/dam/demo/trade` `{ "quoteId" }`: fills a quote in the simulated wallet. The same quote twice is one trade.
- `GET /v1/dam/demo/wallet`: the simulated wallet.
- `POST /v1/dam/demo/tokens/:mint/rewards/fund` `{ "sol": 10 }`, `POST …/rewards/claim` `{ "periodId" }`.
- `POST /v1/dam/demo/tokens/:mint/lock` `{ "behaviour": "BURN" | "FAIL" | "TIMED" | "UNVERIFIED" }`: how the next LP lock turns out.

## X Layer

The same six modules for tokens launched on X Layer through Flap with the DAM split. All routes are under `/v1/x`. Amounts are integer strings in wei: OKB and the tokens both have 18 decimals. A price is OKB-wei per token-wei times 10^12, as on the Solana side. The answers carry the same `asOf`, `network` (`simulation` or `xlayer`) and `simulated` fields.

On a real deployment these routes read Flap's Portal (`0xb30D8c4216E1f21F27444D2FfAee3ad577808678`) and the token's own contracts through the configured X Layer RPC endpoint. **None of this has been run against X Layer**: it is tested against a scripted chain that answers in the encoding Flap's published interfaces describe.

| Route | What it returns | On a real deployment |
| --- | --- | --- |
| `GET /v1/x/explorer?q=` | Launches, newest first. `q` is a token address, a launch transaction, a creator's address, or a name or ticker. `match` says which it was. | The register of launches, each with its transaction hash. |
| `GET /v1/x/tokens/:address/market?interval=` | Price, changes, volume, OKB on the curve, market cap, supply, share of the curve sold, candles, the token's tax. | Curve state from `getTokenV8Safe`, price from a 0.01 OKB `quoteExactInput`, trades from the Portal's `TokenBought`/`TokenSold` events over the last 20,000 blocks. `available: false` with a reason when the chain does not answer or there is no price. |
| `GET /v1/x/tokens/:address/trades?limit=&trader=` | Recent trades, newest first. `trader` marks that address's trades as `mine`. | From the same events. `available: false` when they cannot be read. |
| `GET /v1/x/tokens/:address/holders` | The 20 largest holders, shares of the supply that has been sold and not burned. | **Not connected**: needs an index of the token's transfers. Answers `available: false` with that reason. |
| `POST /v1/x/tokens/:address/quote` | A quote for `{side, amount, slippageBps, from}`: expected and minimum received, impact, expiry. | The Portal's own quote as the trader (`from` is required), and under `wallet` the transactions for the trader's wallet to sign: `swap`, and for a sell with too small an allowance an `approve` of exactly the amount sold. 409 `NO_ROUTE` once the token has left the curve. **The API signs and sends nothing.** |
| `GET /v1/x/tokens/:address/intelligence` | Liquidity Health Score from depth and price impact (stability is not scored), impact at five order sizes, and what the tax has done so far. | Depth from Portal quotes; tax figures from the token and its tax processor. |
| `POST /v1/x/simulate` | `{volume, taxBps, flapFeeBps}` to the tax, Flap's fee, and the three parts. A calculation only. | The same. |
| `GET /v1/x/shield/:query?tamper=` | For a token address or launch transaction: whether the token's contracts report the DAM split with The Big DAM as receiver (`chain`), and the signed launch terms with their checks. | `chain` is asked from X Layer. There is no Shield key, so `available: false` for the signature. |
| `GET /v1/x/tokens/:address/rewards` | The optional reward pot. | **Off**: `available: false`. |
| `GET /v1/x/connect/:address` | `LISTED`, `ELIGIBLE` (DAM split, not listed: report its launch transaction to `POST /v1/x/tokens`), `READ_ONLY` (a Flap tax token with another split or receiver) or `UNSUPPORTED`, with reasons. | From the address's own contracts. |

Demo only (404 elsewhere): `POST /v1/x/demo/trade` (`{quoteId}`, fills once), `GET /v1/x/demo/wallet`, `POST /v1/x/demo/tokens/:address/rewards/fund`, `POST /v1/x/demo/tokens/:address/rewards/claim`, `GET /v1/x/connect/examples`.

A quote in the demo (`wallet` is null there; on a real deployment it holds `chainId`, `approve` and `swap`, each `{to, data, value}`):

```json
{
  "quoteId": "87661767-55f7-4edc-bb2b-f80a0a43b3f1",
  "mint": "0x51a7ed0000000000000000000000000000d57777",
  "side": "BUY",
  "input": "500000000000000000",
  "expectedOut": "12727570936526160406757421",
  "minOut": "12600295227160898802689846",
  "impactPpm": 15894,
  "slippageBps": 100,
  "tradeFee": "15000000000000000",
  "networkFee": null,
  "taxBps": 300,
  "venue": "CURVE",
  "fetchedAt": "2026-12-27T22:18:12.403Z",
  "expiresAt": "2026-12-27T22:18:32.403Z",
  "simulated": true,
  "wallet": null
}
```

`POST /v1/x/simulate` with 1,000 OKB of volume, a 5% tax and a Flap fee of 10% of the tax:

```json
{
  "tax": "50000000000000000000",
  "flapFee": "5000000000000000000",
  "burn": "18000000000000000000",
  "liquidity": "18000000000000000000",
  "bigDam": "9000000000000000000",
  "reconciles": true,
  "split": {
    "bigDamBps": 2000,
    "burnBps": 4000,
    "liquidityBps": 4000
  },
  "note": "A calculation only. Flap's fee is Flap's to set: the figure used here is the one you entered.",
  "simulated": true
}
```

`GET /v1/x/connect/:address` for a Flap token with another split (a fixed demo example):

```json
{
  "mint": "0x51a7ed0000000000000000000000000000ff7777",
  "status": "READ_ONLY",
  "label": "Read only",
  "reasons": [
    "A Flap tax token with another split or another receiver than DAM's.",
    "The split is written into a token when it is created and cannot be changed, so it cannot become a DAM token. Only tokens launched with the DAM split are listed."
  ],
  "next": null,
  "token": {
    "name": null,
    "symbol": null,
    "taxBuyBps": 300,
    "taxSellBps": 300,
    "receiver": "0x51a7ed00000000000000000000000000000000bb",
    "split": {
      "bigDamBps": 10000,
      "burnBps": 0,
      "liquidityBps": 0,
      "dividendBps": 0,
      "flapFeeBps": 0,
      "paidInOkb": true
    }
  },
  "consequences": [
    "Looking changes nothing. This page asks for no wallet.",
    "A token's tax, split and receiver are written in when Flap creates it. DAM.FUN cannot change them for any token, listed or not, and does not take over anyone's fees."
  ],
  "asOf": "2026-12-27T22:18:12.419Z",
  "network": "simulation",
  "simulated": true
}
```

Errors on these routes: 400 `BAD_REQUEST`, 400 `NEED_WALLET` (a real quote without `from`), 404 `NOT_FOUND`, 404 `UNKNOWN_QUOTE`, 409 `QUOTE_EXPIRED`, `PRICE_MOVED`, `INSUFFICIENT_FUNDS`, `NO_ROUTE`, `NO_QUOTE`, and the reward claim errors of the Solana side; 502 `CHAIN_UNREADABLE`.

## What the API never returns

Secrets, private keys, a signer's state, admin operations, or anything about a visitor. The Shield routes return public keys only.
