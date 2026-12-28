# Utrulling av DAM.FUN på X Layer

Steg for steg, i den rekkefølgen det må gjøres. Bytt ut de to tingene som står med store bokstaver:

- `DITT-DOMENE` med domenet du kjøper, for eksempel `dam.fun`
- `0xDIN-ADRESSE` med adressen til The Big DAM på X Layer

Ingenting her er prøvd mot X Layer ennå. Den første lanseringen i steg 6 er testen.

## 1. Det du må ha klart

- Domenet er kjøpt.
- En ny lommebok (OKX Wallet eller MetaMask) bare for The Big DAM. Gjenopprettingsordene står på papir, ikke i chat og ikke på serveren.
- Litt OKB på X Layer i en annen lommebok, til gebyret for testlanseringen.

Adressen kan ikke byttes av deg etterpå for tokens som allerede er lansert. Mister du tilgangen til lommeboken, er pengene som sendes dit tapt.

## 2. Pek domenet til app-serveren

Hos domeneselgeren, tre A-oppføringer som alle peker på IP-adressen til app-serveren:

| Navn | Peker på |
| --- | --- |
| `DITT-DOMENE` | app-serverens IP |
| `api.DITT-DOMENE` | app-serverens IP |
| `admin.DITT-DOMENE` | app-serverens IP |

`www.DITT-DOMENE` er ikke satt opp på serveren, så ikke lenk til den.

Igloo-domenet lar du stå som det er. Det peker allerede på samme server.

## 3. Innstillinger på GitHub (valgfritt)

Hopp over hele dette steget første gang. Da bygger serveren alt selv i steg 5. Det tar lengre tid per utrulling, men krever ingenting på GitHub. Gjør steget senere hvis du vil at utrulling skal gå raskere.

På github.com/CyberTracker-hub/holderflow:

1. **Settings > Secrets and variables > Actions > Variables.** Legg inn disse. De er ikke hemmelige, de bygges inn i den offentlige nettsiden. Verdiene må være helt like de i `.env.production` på serveren (steg 4).

   | Variabel | Verdi |
   | --- | --- |
   | `NEXT_PUBLIC_APP_URL` | `https://DITT-DOMENE` |
   | `NEXT_PUBLIC_API_URL` | `https://api.DITT-DOMENE` |
   | `NEXT_PUBLIC_SOLANA_NETWORK` | samme som på serveren |
   | `NEXT_PUBLIC_SOLANA_RPC_URL` | samme som på serveren |
   | `RECIPIENT_MODE` | samme som på serveren |
   | `CREATOR_REFUNDS_ENABLED` | samme som på serveren |
   | `MAIN_TOKEN_MINT` | samme som på serveren |
   | `CENTRAL_FEE_SHARE_BPS` | samme som på serveren |
   | `NEXT_PUBLIC_VERIFY_RPC_URLS` | samme som på serveren (kan være tom) |
   | `IGLOO_DOMAIN` | `igloopad.fun` |

   Finn serverens verdier slik (skriver ikke ut noe hemmelig):

   ```bash
   cd /opt/holderflow
   sudo grep -E "^(NEXT_PUBLIC_SOLANA_NETWORK|NEXT_PUBLIC_SOLANA_RPC_URL|RECIPIENT_MODE|CREATOR_REFUNDS_ENABLED|MAIN_TOKEN_MINT|CENTRAL_FEE_SHARE_BPS|NEXT_PUBLIC_VERIFY_RPC_URLS)=" .env.production
   ```

   Står det en nøkkel i `NEXT_PUBLIC_SOLANA_RPC_URL`, er den allerede offentlig i nettsiden. Slik var det før også.

2. **Actions > Images > Run workflow**, velg grenen `dam-v2`. Vent til alle fire er grønne.
3. **Packages** (på forsiden til organisasjonen): åpne hver av `holderflow-services`, `holderflow-web`, `holderflow-admin` og `holderflow-igloo`, og velg **Package settings > Change visibility > Public**. Da kan serveren hente dem uten innlogging.

## 4. Innstillinger på app-serveren

```bash
cd /opt/holderflow
sudo cp .env.production .env.production.bak-$(date +%F)
sudo nano .env.production
```

Endre eller legg til disse linjene:

```
APP_DOMAIN=DITT-DOMENE
API_DOMAIN=api.DITT-DOMENE
ADMIN_DOMAIN=admin.DITT-DOMENE
NEXT_PUBLIC_APP_URL=https://DITT-DOMENE
NEXT_PUBLIC_API_URL=https://api.DITT-DOMENE
ADMIN_APP_URL=https://admin.DITT-DOMENE
IGLOO_DOMAIN=igloopad.fun
XLAYER_BIG_DAM_ADDRESS=0xDIN-ADRESSE
XLAYER_MAIN_TOKEN_ADDRESS=
XLAYER_RPC_URL=https://rpc.xlayer.tech
NEXT_PUBLIC_BRAND_NAME=
```

`XLAYER_MAIN_TOKEN_ADDRESS` står tom til hovedtokenet er lansert. Når du har lansert det, limer du inn adressen her og ruller ut på nytt. Da viser siden adressen på The Big DAM-kortet. Innstillingen endrer bare tekst og en lenke. Den kjøper, brenner eller sender ingenting.

Regelen på siden er halvparten til kjøp og brenning av hovedtokenet, og halvparten til likviditet. The Big DAM kjøper og brenner ikke av seg selv. Det er en adresse du styrer, så hvert kjøp, hver brenning og hvert likviditetsinnskudd er en transaksjon du selv sender fra den lommeboken. Siden sier dette åpent.

La disse stå avslått. De gjelder Solana-motoren, som ikke skal på nå:

```
DAM_EXECUTION_ENABLED=false
DAM_MAINNET_EXECUTION=false
DAM_ENGINE_MINTS=
```

`CENTRAL_FEE_SHARE_BPS` og `RECIPIENT_MODE` rører du ikke. De gjelder Solana, og et bytte der endrer hva nye låser på Solana gjør.

## 5. Rull ut

```bash
cd /opt/holderflow
git fetch origin
git checkout dam-v2
git pull
./scripts/app-up.sh
```

Serveren bygger alt selv. Det tar en stund. Oppstarten kjører databaseendringene først (nye tabeller, ingenting slettes), og skriptet stopper hvis noe ikke stemmer.

Har du gjort steg 3, kan du bruke `./scripts/app-up.sh --pull` i stedet. Da hentes ferdige pakker fra GitHub. Sier skriptet at pakkene er bygget med andre innstillinger, er en verdi i steg 3 ulik steg 4.

`NEXT_PUBLIC_XLAYER_ONLY` og `XLAYER_API_IN_SITE` skal ikke stå i `.env.production` på serveren. De er bare for Vercel (se `VERCEL.md`).

Sjekk:

```bash
curl -s https://api.DITT-DOMENE/v1/x/config
```

Svaret skal ha `"enabled":true` og adressen din under `"bigDam"`.

## 6. Testlansering (før du sier noe offentlig)

1. Åpne `https://DITT-DOMENE/x/launch` med en lommebok som har litt OKB på X Layer.
2. Lag et test-token med et navn ingen bryr seg om. La «Your first buy» stå tom.
3. Les gjennom «Review before you sign». Mottakeren skal være adressen din.
4. Signer. Tokenet skal dukke opp på forsiden etter noen sekunder.

Stopper siden før signering med en feilmelding fra kjeden, er det ingenting som er sendt. Kopier meldingen til meg.

Kontroller på tokensiden, under «On X Layer now»:

- **The receiver is** viser adressen din med merket «The Big DAM».
- **Split in force** viser 40 % brent, 40 % likviditet, 20 % til mottakeren.
- **Flap's own fee** viser et tall som virker rimelig. Sammenlign med det Flap viser for tokenet.
- Ingen linjer sier «Not read». Gjør noen det, send meg et skjermbilde.

Kontroller også at «Open on Flap» åpner riktig token hos Flap, og at «The launch transaction» åpner riktig transaksjon i utforskeren.

Gjør et lite kjøp og et lite salg av test-tokenet hos Flap. Etterpå skal **Paid to the receiver so far** eller beløpet som venter være større enn null.

## 7. Hvis noe går galt

Tilbake til forrige versjon:

```bash
cd /opt/holderflow
sudo cp .env.production.bak-DATO .env.production
git checkout main
./scripts/app-up.sh
```

De nye tabellene blir liggende. De skader ikke den gamle versjonen.

Tokens som er lansert på X Layer, ligger hos Flap og påvirkes ikke av at siden rulles tilbake.

## Ting du må vite før du annonserer

- Flap tar sitt eget gebyr av skatten først. 40/40/20 gjelder resten.
- Du og skaperen kan ikke endre fordelingen. Flaps administratorer kan bytte adressen som mottar The Big DAM sin del.
- DAM.FUN har ingen avtale med Flap, OKX eller X Layer. Ikke skriv at dere samarbeider.
- Siden sier at The Big DAM sin del brukes halvt til å kjøpe og brenne hovedtokenet og halvt til likviditet. Ingen kontrakt gjør det for deg: du må selv sende de transaksjonene, ellers stemmer ikke det siden sier.
