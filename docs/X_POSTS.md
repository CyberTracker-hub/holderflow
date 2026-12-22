# Automatic posts on X

Off by default. When switched on, the worker posts from the platform's own X account.
Every figure in a post is read from rows the engine wrote after a transaction was confirmed
on-chain. No post says anything about price.

## What is posted

| Post | When | Key (can exist once) |
| --- | --- | --- |
| Block digest | A coin built at least one block since its last digest, at most once per `X_POSTS_DIGEST_HOURS` | `digest:<mint>:<block>` |
| Blocks milestone | A coin reaches 1, 10, 25, 50, 100, 250, 500, 1,000, 2,500 or 5,000 blocks | `blocks:<mint>:<n>` |
| Supply milestone | A coin's vault has burned 1, 2, 5, 10, 15, 20, 25, 30, 40 or 50% of the registered supply | `frozen:<mint>:<bps>` |
| Village milestone | 10, 25, 50, 100, 250, 500 or 1,000 coins registered | `village:<n>` |

Nothing that happened before posting was switched on is ever posted: the first run only takes
stock. When several milestones are passed in one step, only the highest is posted.

`X_POSTS_SCOPE=main` (the default) posts about the main token and the village only.
`X_POSTS_SCOPE=all` posts about every coin. Anyone can launch a coin and choose its name, so
with `all` the account repeats names nobody reviewed. A coin is named by its symbol with
everything but letters and digits removed (at most 12 characters).

## Limits

- At most `X_POSTS_MAX_PER_DAY` posts in any 24 hours (default 12). Posts over the limit wait.
- A post that has waited 12 hours is dropped, not sent late.
- One post per minute at most.
- A refusal by X that will not change (duplicate text, missing permission, wrong keys) is not
  retried. No answer, rate limiting and server errors are retried, three attempts in all. X
  refuses a second post with identical text, so a retry cannot post twice.
- X's self-serve API allows one cashtag per post; no text here has more.

Every post, sent or not, is a row in the operator console's job list under queue `x-posts`,
with its text, the post id X returned, or the reason it was not sent.

## Switching it on

1. Create an app at console.x.com (pay-per-use; a post costs a few cents) and set its
   permission to **Read and write**.
2. Create the access token and secret for the posting account **after** setting that permission.
3. On the app server, put the four values in `.env.production`
   (`X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET`) and set
   `X_POSTS_ENABLED=true`. They are not wallet keys and never reach the signing server.
4. `./scripts/app-up.sh`. The preflight prints an "X posts" line; the worker log says
   `x posts: on`, or names the keys that are missing.

The keys are only checked by X when the first post is sent. Nothing in this repository has
been run against the live X API: the request format and signature are tested against X's
documentation, including its worked signature example.
