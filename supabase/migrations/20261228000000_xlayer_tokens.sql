-- DAM.FUN on X Layer: the register of tokens launched through Flap with the DAM split.
-- One table. The website's own server writes a row only after it has read the launch
-- transaction from X Layer itself; nothing a visitor claims is stored.
--
-- Row level security is on and no policy is given, so the public (anon) key can neither read
-- nor write this table. Only the server's secret key can. Visitors read the register through
-- the website's API.
--
-- To take it back out:  drop table public.xlayer_tokens;

create table public.xlayer_tokens (
  address text primary key,
  creator text not null,
  name text not null,
  symbol text not null,
  meta text not null,
  tax_buy_bps integer not null,
  tax_sell_bps integer not null,
  tx_hash text not null unique,
  first_buy_wei text not null,
  created_at timestamptz not null default now()
);

create index xlayer_tokens_created_at_idx on public.xlayer_tokens (created_at desc);
-- Addresses are looked up without regard to letter case.
create index xlayer_tokens_address_lower_idx on public.xlayer_tokens (lower(address));

alter table public.xlayer_tokens enable row level security;
