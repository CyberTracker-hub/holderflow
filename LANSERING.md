# Lansering av HOLDERFLOW

> **DAM.FUN (27.12.2026):** Nettstedet er bygget om til DAM.FUN. Nye låser deler nå 80/20 (80 % til tokenets egen dam, 20 % til The Big DAM) i stedet for 70/30. Coins som allerede er låst, beholder delingen sin. Les [docs/DAM.md](./docs/DAM.md) før du ruller ut: DAM-syklusen (tilbakekjøp, likviditet, Reservoir) er bare testet i simulering og er avslått mot ekte kjeder.

Dette er oppskriften fra tom server til en plattform som kjører. Følg den ovenfra og ned.

**Les dette først.** Koden er testet lokalt og i Docker, men den har aldri snakket med ekte Solana, Pump.fun eller Jupiter. Den første gangen det skjer, er når du kjører steg 4 og 6 under. Derfor er rekkefølgen: devnet først, så mainnet med små beløp, så åpent for andre. Ikke hopp over devnet.

## Det du må skaffe

| Hva | Hvorfor | Hvor |
| --- | --- | --- |
| To Linux-servere i samme private nett | Én til nettsiden, én bare til nøklene | For eksempel Hetzner Cloud: to servere i samme prosjekt med et privat nettverk. Ubuntu 24.04. App-serveren trenger minst 4 GB minne og 40 GB disk, signeringsserveren klarer seg med 2 GB |
| Et domene | Nettsiden, API og adminpanel | Hvilken som helst registrar. Du trenger tre DNS-pekere: `dittdomene.no`, `api.dittdomene.no`, `admin.dittdomene.no`, alle til app-serverens offentlige IP |
| Solana RPC-nøkkel | All lesing og sending på Solana | Helius eller en annen leverandør. Lag to nøkler: én til app-serveren og én til signeringsserveren |
| Jupiter API-nøkkel | Kjøp av tokens som har forlatt bonding curve | Jupiters utviklerportal (developers.jup.ag/portal). Trengs bare på mainnet |
| En Solana-lommebok som er din | Du logger inn i adminpanelet med den | Phantom eller Solflare. Bruk en egen lommebok, ikke den du handler med |
| Pinata-nøkkel (valgfritt) | Så «Launch a token» kan laste opp bilde selv | pinata.cloud. Uten den må den som lanserer lime inn en ferdig metadata-lenke |

Du skriver aldri inn private nøkler eller seed-fraser noe sted. Plattformen ber aldri om det.

## Hvor nøklene ligger

Dette valgte jeg for deg, siden du ba om det:

- Hver kampanje får sin egen vault-nøkkel. Den lages på **signeringsserveren** og forlater den aldri.
- Nøklene ligger kryptert på disken der. Hovednøkkelen som åpner dem, ligger i en egen fil som bare signeringstjenesten kan lese.
- Signeringsserveren er ikke på internett. Bare app-serveren når den, over det private nettet.
- App-serveren kan be om en signatur, men bare for tre ting: kjøpe kampanjens token, sende det til påmeldte mottakere, og sende resten tilbake til creator når kampanjen er stengt.

Det betyr: Blir nettsiden hacket, får ikke angriperen nøklene. Blir signeringsserveren hacket, er pengene i alle vaults tapt. Pass på den serveren.

## Steg 1: Gjør klar begge serverne

På **begge** serverne:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo apt-get install -y unzip
# last opp holderflow.zip til /opt (for eksempel med scp), og så:
cd /opt && sudo unzip holderflow.zip && cd holderflow
ls package.json          # skal finnes
```

Brannmur (i Hetzner-panelet eller med `ufw`):

- **Signeringsserveren:** steng alt innkommende fra internett unntatt SSH fra din egen IP. Port 4100 skal bare være åpen på det private nettet.
- **App-serveren:** åpne 80 og 443 for alle, SSH bare fra din egen IP.

## Steg 2: Signeringsserveren

```bash
cd /opt/holderflow
sudo ./scripts/signer-init.sh
```

Skriptet spør om nettverk (svar `devnet` første gang), RPC-adresse og serverens private IP. Så viser det tre ting:

1. **Hovednøkkelen.** Skriv den ned og legg den et annet sted enn på serveren, for eksempel i en passordbehandler. Den vises bare én gang. Mister du både serveren og denne nøkkelen, er pengene i alle vaults borte for alltid.
2. Signeringsadressen.
3. Signeringstokenet.

De to siste trenger du i steg 3. Start så tjenesten:

```bash
sudo ./scripts/signer-up.sh
```

Første gang tar det noen minutter. Den er ferdig når det står «Signer is running».

## Steg 3: App-serveren

Sett opp DNS-pekerne først. Så:

```bash
cd /opt/holderflow
sudo ./scripts/app-init.sh
```

Skriptet spør om domene, e-post, RPC-adresse, Jupiter-nøkkel, Pinata-nøkkel (valgfri), signeringsadressen og tokenet fra steg 2, og din egen lommebokadresse. Det lager alle passord selv.

```bash
sudo ./scripts/app-up.sh
```

Dette bygger og starter alt, henter TLS-sertifikater og kjører en sjekk til slutt. Sjekken skriver én linje per ting:

```
PASS  Solana RPC: cluster     devnet, slot 412345678
PASS  Signing service         reachable at 10.0.0.3:4100, token accepted
PASS  Execution               spending is OFF (EXECUTION_DISABLED). …
```

Alt skal være `PASS`, `SKIP` eller `WARN`. Står det `FAIL`, forklarer linjen hva som er galt. Rett det og kjør `sudo ./scripts/app-up.sh` på nytt. Ingenting bruker penger ennå.

## Steg 4: Test på devnet

Nå finnes nettsiden på domenet ditt, med et gult banner som sier at dette er et testnett.

1. Åpne `admin.dittdomene.no` og logg inn med lommeboken din.
2. Lag en test-token med «Launch a token» på siden din. Pump-programmet finnes på devnet, men Pump.fun sin egen nettside gjør det ikke.
3. Registrer tokenet under «Register», med samme lommebok som laget det.
4. Meld på to–tre test-lommebøker under «Enroll».
5. Slå på utførelse: åpne `.env.production`, sett `DISTRIBUTION_EXECUTION_ENABLED=true`, kjør `sudo ./scripts/app-up.sh`.
6. Send litt devnet-SOL til vault-adressen som kampanjesiden viser.
7. Se at det skjer: innskudd, kjøp, utdeling. Hver linje i aktivitetslisten har en Solscan-lenke.
8. Steng kampanjen og se at resten av pengene kommer tilbake til creator-lommeboken.

Jupiter finnes ikke på devnet. Der testes bare tokens som fortsatt ligger på bonding curve.

**Si ifra til meg hva som skjer i dette steget.** Feiler noe her, er det dette jeg må rette. Kopier feilmeldingen fra siden eller fra `docker compose logs`.

## Steg 5: Bytt til mainnet

Start med blanke servere eller slett alt fra devnet først. Devnet-nøkler og mainnet-nøkler skal aldri blandes.

```bash
# på begge serverne
cd /opt/holderflow
sudo docker compose -p holderflow down -v; sudo docker compose -p holderflow-signer down -v
sudo rm -rf .env.production .env.signer secrets
```

Kjør steg 2 og 3 på nytt, og svar `mainnet-beta` på nettverk. Signeringsskriptet ber deg da skrive `I_UNDERSTAND_THIS_SIGNS_REAL_SOL`. Skriv ned den nye hovednøkkelen.

Kjør sjekken med ditt eget token. Da henter den også en ekte rute fra Jupiter og kontrollerer den, uten å signere noe:

```bash
sudo ./scripts/preflight.sh <mint-adressen til tokenet ditt>
```

## Steg 6: Slå på ekte penger

Tre brytere må stå på. Det er med vilje, slik at det ikke kan skje ved et uhell.

1. I `.env.production` på app-serveren:
   ```
   DISTRIBUTION_EXECUTION_ENABLED=true
   MAINNET_EXECUTION_ENABLED=true
   MAINNET_EXECUTION_ACK=I_UNDERSTAND_THIS_SPENDS_REAL_SOL
   ```
2. Kjør `sudo ./scripts/app-up.sh`.
3. Logg inn på `admin.dittdomene.no`, gå til «Emergency controls» og godkjenn mainnet.

Gjør den første runden med ditt eget token og 0,1 SOL. Sjekk på Solscan at kjøpet og utdelingen ble som siden sier. Steng kampanjen og sjekk at resten kom tilbake. Først da åpner du for andre.

## Grenser som gjelder

| Grense | Verdi | Hvor den endres |
| --- | --- | --- |
| Per døgn | **Ingen**, slik du ba om | `MAX_DAILY_SOL` i `.env.production` |
| Per runde | 5 SOL | `MAX_ROUND_SOL` i `.env.production` og `SIGNER_MAX_TX_SOL` i `.env.signer`. Begge må endres |
| Slippage | Maks 3 % | `MAX_SLIPPAGE_BPS` |
| Prispåvirkning | Maks 5 % | `MAX_PRICE_IMPACT_BPS` |
| Reserve i hver vault | 0,02 SOL | `OPERATIONAL_RESERVE_SOL` |

En creator kan sette strengere grenser for sin egen kampanje, også en døgngrense.

Uten døgngrense er det bare rundegrensen og tiden mellom rundene som bremser. Hvis noe går galt i programvaren, kan en vault tømmes på timer i stedet for dager. Pengene kan fortsatt bare gå til kjøp av kampanjens eget token og til påmeldte lommebøker, ikke til en fremmed adresse. Vil du ha en grense likevel, er det én linje.

## Creator fees inn i vaulten

Når en creator har lagt vaulten inn som mottaker av creator fees på pump.fun, henter systemet pengene inn av seg selv. Det sjekker hvert femte minutt, og henter når det ligger minst 0,005 SOL og venter. Vaulten betaler nettverksavgiften (under 0,00002 SOL per gang).

Dette krever oppdatert signeringsserver. `./scripts/preflight.sh` har en linje «Creator fees» som sier fra hvis den er for gammel.

Selve oppsettet på pump.fun gjør creator én gang. Pump.fun låser fordelingen etter første gang, så den kan ikke endres etterpå.

## Hvem som får tokens

Du velger én av to måter. Valget gjelder alle kampanjer på siden.

| Valg | Hvem får | Hvor ofte |
| --- | --- | --- |
| `enrolled` (standard) | Lommebøker som har meldt seg på under «Enroll» og ikke holder tokenet fra før | Én gang per kampanje |
| `holders` | Alle lommebøker som holder tokenet. Den som holder mest, får mest | Hver runde |

Slik bytter du til `holders`:

```bash
# 1. På signeringsserveren (alltid først)
cd /opt/holderflow && sudo git pull && sudo ./scripts/signer-up.sh

# 2. På app-serveren
cd /opt/holderflow && sudo git pull
sudo ./scripts/recipient-mode.sh holders
sudo ./scripts/app-up.sh
```

Skriptet i punkt 2 sier fra hvis signeringsserveren ikke er oppdatert, og endrer da ingenting. Bytt tilbake med `sudo ./scripts/recipient-mode.sh enrolled` og `sudo ./scripts/app-up.sh`.

Med `holders` gjelder dette:

- Creator-lommeboken får aldri noe fra sin egen kampanje. Vaulten, bonding-kurven og andre programadresser får heller ikke.
- En holder kan melde seg av på siden med én signatur, og melde seg på igjen på samme måte.
- En holder som ville fått mindre enn det koster å sende, hoppes over den runden.
- «Maximum recipients per round» i kampanjen bestemmer hvor mange holdere som får. Er det flere holdere enn det, får de største.
- Reglene om lommebokens alder og aktivitet, og «Minimum value per recipient», brukes ikke.
- Ingen nye holdere kommer til på denne måten. Alle som får, holder tokenet fra før.
- Noen kan kjøpe rett før en runde, få sin del og selge etterpå. Det kan ikke hindres når holdere belønnes etter saldo.

## IGLOO-modellen

Slik fungerer den: hver coin får sin egen vault (igloo). Creator fees låses til vaulten. Vaulten kjøper coinen og brenner det den kjøper.

- **Seal:** prisen vaulten betalte er lik eller høyere enn forrige kjøp (eller det er første kjøp). Da brennes alt vaulten holder.
- **Fracture:** prisen er lavere enn forrige kjøp. Da brennes halvparten av det nye kjøpet. Resten blir låst i vaulten og brennes ved neste Seal.
- **80/20 (før DAM: 70/30):** låseknappen sender 80 % av coinens creator fees til coinens egen vault og 20 % til sentral-vaulten (styres av `CENTRAL_FEE_SHARE_BPS`, standard 2000). Sentral-vaulten er vaulten til hovedtokenet ($IGLOO). Hovedtokenet sender 100 % til sin egen vault.

Ingenting selges, og ingenting deles ut. En lås på Pump.fun kan aldri endres.

### Slå på modellen (gjør det i denne rekkefølgen)

1. **Signer-serveren:**

   ```
   cd /opt/holderflow && git pull
   ./scripts/signer-burn-only.sh on
   ./scripts/signer-up.sh
   ```

2. **App-serveren:**

   ```
   cd /opt/holderflow && git pull
   ./scripts/recipient-mode.sh burn
   ./scripts/app-up.sh
   ```

   Nå viser nettsiden IGLOO-modellen. Låseknappen låser ingenting ennå, fordi sentral-vaulten ikke finnes.

3. **Lag $IGLOO.** Bruk «Launch» på nettsiden (eller lag den på Pump.fun). Kopier mint-adressen.

4. **App-serveren:** fortell systemet hvilken coin som er hovedtokenet.

   ```
   ./scripts/main-token.sh <mint-adressen til $IGLOO>
   ./scripts/app-up.sh
   ```

5. **Registrer $IGLOO** på nettsiden («Register») hvis det ikke skjedde etter launch. Da får den en vault. Det er sentral-vaulten.

6. **Lås feesa til $IGLOO.** Gå til siden for $IGLOO og trykk på låseknappen. Den skal si 100 % til vaulten. Signer i walleten.

7. **Sjekk:** kjør `./scripts/preflight.sh` på app-serveren. «Central vault» skal være PASS. «Recipients» skal si at vaults kjøper, låser og brenner.

Etter dette låser alle andre coins 80/20 med knappen.

### Viktig

- Sett hovedtokenet **før** noen andre låser. Knappen nekter uansett å låse før sentral-vaulten finnes.
- Ikke bytt hovedtoken etterpå. Coins som allerede har låst, betaler fortsatt til den gamle vaulten for alltid.
- BALL (testcoinen) er allerede låst 100 % til sin egen vault. Det kan ikke endres.
- Ingen brenning og ingen delt lås (verken 70/30 eller 80/20) er kjørt med ekte penger ennå. Første gang er testen. Start med små beløp.
- Dette er ikke juridisk vurdert. Et hovedtoken som får 30 % av feesa fra alle andre coins bør en advokat se på før du markedsfører det.

## Pengene i vaulten blir i coinen

Det som kommer inn i en vault, kan bare brukes til å kjøpe tokenet og dele det ut. Ingenting betales tilbake til creator.

- En kampanje kan ikke stenges. Creator kan sette den på pause og starte den igjen. Pause stopper rundene, men frigjør ingen penger.
- Signeringsserveren nekter å signere en utbetaling til creator, uansett hva resten av systemet ber om.
- `./scripts/preflight.sh` har en linje «Vault funds». Den skal si at signeringsserveren nekter. Sier den WARN, må signeringsserveren oppdateres.
- Dette gjelder også SOL som noen sender rett til vaulten. Send bare det som skal brukes på coinen.

To ting du ikke kan love noen:

- Det er programvaren og du som drifter den som håndhever dette, ikke et program på kjeden. Du kan selv skru det av (se under).
- Pump.fun kan flytte creator-feesene til en coin. Creator kan ikke endre en låst fordeling.

Skru på tilbakebetaling igjen (for eksempel hvis siden skal legges ned): sett `CREATOR_REFUNDS_ENABLED=true` i `.env.production` på app-serveren og `SIGNER_REFUNDS_ENABLED=true` i `.env.signer` på signeringsserveren, og kjør `app-up.sh` og `signer-up.sh`. Da kan creator stenge kampanjen og få det som ligger igjen sendt til creator-lommeboken, som er den eneste adressen en vault kan betale til.

## Backup

Sett opp dette samme dag som du går på mainnet.

**Signeringsserveren**, etter hver nye kampanje og ellers hver natt:

```bash
sudo ./scripts/signer-backup.sh
```

Filen havner i `backups/`. Kopier den bort fra serveren. Den er kryptert og er ubrukelig uten hovednøkkelen.

**App-serveren**, hver natt:

```bash
sudo ./scripts/app-backup.sh
```

Linjene du kan lime inn i `crontab -e` står øverst i hvert skript.

Å gjenopprette signeringsserveren på en ny server:

```bash
sudo ./scripts/signer-init.sh                       # lager oppsettet på nytt
sudo ./scripts/signer-restore.sh backups/signer-keys-<dato>.tgz
```

Det siste skriptet ber om den **gamle** hovednøkkelen, legger nøklene tilbake og starter tjenesten. Tjenesten nekter å starte hvis hovednøkkelen ikke åpner alle nøklene, så du ser med en gang om noe er feil. Husk å sette det gamle signeringstokenet i `secrets/signer_auth.token`, eller det nye i `.env.production` på app-serveren. Prøv dette én gang på devnet før du trenger det.

## Nødstopp

| Situasjon | Gjør dette |
| --- | --- |
| Noe ser galt ut | Adminpanelet → «Emergency controls» → «Global execution pause». Ingen kjøp eller utdelinger. Tilbakebetaling til creator virker fortsatt |
| Du tror signeringsserveren er brutt inn i | `curl -X POST -H "Authorization: Bearer <token>" http://<privat-ip>:4100/v1/halt`. Da signeres ingenting, heller ikke tilbakebetalinger, før du selv fjerner HALT-filen på serveren |
| Du vil avvikle alt | Adminpanelet → «Campaigns» → «Close and refund creator» på hver kampanje |

## Ting som ikke er med

Disse må du vite om før du tar imot andres penger:

- **Plattformen tar ingen avgift.** Det finnes ingen inntekt i koden. Vil du ha en avgift, må du si hvor mange prosent og til hvilken lommebok, så bygger jeg det.
- **Ingen uavhengig sikkerhetsgjennomgang.** Jeg har testet koden, men ingen andre har prøvd å bryte den. Det bør skje før store beløp.
- **Juridisk.** Plattformen oppbevarer og bruker andres penger. I Norge og EU kan det kreve tillatelse. Jeg er ikke advokat. Snakk med en før du åpner for andre enn deg selv.
- **Falske lommebøker.** Én person kan melde på mange lommebøker og hente mange utdelinger. Vernet mot dette er svakt.
- **Priser i dollar og markedsverdi** vises som «—». Det er ingen priskilde koblet til.
- **Feilvarsling.** Ingen varsler deg hvis noe stopper. Se i adminpanelet og i `docker compose logs`.
- **Jupiter, Pump.fun og Pinata** er skrevet etter dokumentasjonen deres og testet mot etterligninger. Steg 4 og 5 er den første ekte testen.

## Nyttige kommandoer

```bash
sudo ./scripts/preflight.sh                 # sjekk alt på nytt
sudo docker compose -p holderflow ps        # hva kjører
sudo docker compose -p holderflow logs --tail 100 api worker indexer
sudo docker compose -p holderflow-signer logs --tail 100 signer   # på signeringsserveren
```

Oppdatere til ny versjon: pakk ut den nye zip-filen over den gamle mappen og kjør `sudo ./scripts/app-up.sh` og `sudo ./scripts/signer-up.sh`. Filene `.env.production`, `.env.signer`, `secrets/` og `backups/` ligger ikke i zip-filen og blir ikke rørt.
